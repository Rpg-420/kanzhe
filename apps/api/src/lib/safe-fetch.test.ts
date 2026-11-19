import { test } from 'node:test';
import assert from 'node:assert/strict';
import { UnsafeUrlError } from './url-guard';
import { assertPublicAddresses, pickPublicAddress, safeFetch, safeLookup, type AddressResolver, type ResolvedAddress } from './safe-fetch';

/** Resolve an IP literal through safeLookup without touching the network. */
function lookup(host: string, opts: { all?: boolean; family?: number } = {}) {
  return new Promise<{ err: Error | null; address: string | ResolvedAddress[]; family?: number }>((resolve) => {
    safeLookup(host, opts, (err, address, family) => resolve({ err, address, family }));
  });
}

test('assertPublicAddresses accepts an all-public set and refuses any private entry', () => {
  assert.doesNotThrow(() => assertPublicAddresses('ok', [
    { address: '93.184.216.34', family: 4 },
    { address: '2606:2800:220:1:248:1893:25c8:1946', family: 6 },
  ]));
  assert.throws(() => assertPublicAddresses('bad', [{ address: '10.0.0.5', family: 4 }]), UnsafeUrlError);
  assert.throws(() => assertPublicAddresses('mixed', [
    { address: '93.184.216.34', family: 4 },
    { address: '127.0.0.1', family: 4 },
  ]), UnsafeUrlError, 'one rebinding answer poisons the whole set');
});

test('assertPublicAddresses refuses an empty answer', () => {
  assert.throws(() => assertPublicAddresses('empty', []), UnsafeUrlError);
});

test('pickPublicAddress honours a requested family', () => {
  const set: ResolvedAddress[] = [
    { address: '93.184.216.34', family: 4 },
    { address: '2606:2800:220:1:248:1893:25c8:1946', family: 6 },
  ];
  assert.equal(pickPublicAddress('h', set).family, 4);
  assert.equal(pickPublicAddress('h', set, 6).address, '2606:2800:220:1:248:1893:25c8:1946');
});

test('safeLookup refuses an IP literal that is private (dial-time guard)', async () => {
  const r = await lookup('127.0.0.1');
  assert.ok(r.err instanceof UnsafeUrlError);
});

test('safeLookup returns a public IP literal unchanged', async () => {
  const r = await lookup('93.184.216.34');
  assert.equal(r.err, null);
  assert.equal(r.address, '93.184.216.34');
  assert.equal(r.family, 4);
});

test('safeLookup refuses IPv6 loopback and documentation ranges', async () => {
  assert.ok((await lookup('::1')).err instanceof UnsafeUrlError);
  assert.ok((await lookup('2001:db8::1')).err instanceof UnsafeUrlError);
});

/** Drive safeLookup with a fake resolver — deterministic, never touches DNS. */
function lookupWith(resolver: AddressResolver, host: string, opts: { all?: boolean; family?: number } = {}) {
  return new Promise<{ err: Error | null; address: string | ResolvedAddress[]; family?: number }>((resolve) => {
    safeLookup(host, opts, (err, address, family) => resolve({ err, address, family }), resolver);
  });
}

const BOTH_FAMILIES: ResolvedAddress[] = [
  { address: '93.184.216.34', family: 4 },
  { address: '2606:2800:220:1:248:1893:25c8:1946', family: 6 },
];

test('safeLookup refuses a name that resolves to a mixed public + private set (DNS rebinding)', async () => {
  const r = await lookupWith(async () => [{ address: '93.184.216.34', family: 4 }, { address: '10.0.0.5', family: 4 }], 'evil.test');
  assert.ok(r.err instanceof UnsafeUrlError);
});

test('safeLookup dials a public answer, honoring all and a requested family', async () => {
  const single = await lookupWith(async () => BOTH_FAMILIES, 'ok.test');
  assert.equal(single.err, null);
  assert.equal(single.address, '93.184.216.34');
  assert.equal(single.family, 4);

  const all = await lookupWith(async () => BOTH_FAMILIES, 'ok.test', { all: true });
  assert.deepEqual(all.address, BOTH_FAMILIES);

  const v6 = await lookupWith(async () => BOTH_FAMILIES, 'ok.test', { family: 6 });
  assert.equal(v6.address, '2606:2800:220:1:248:1893:25c8:1946');
});

test('safeLookup returns ENOTFOUND when a requested family has no record', async () => {
  const r = await lookupWith(async () => [{ address: '93.184.216.34', family: 4 }], 'a-only.test', { family: 6 });
  assert.equal((r.err as { code?: string })?.code, 'ENOTFOUND');
});

test('safeLookup surfaces a resolver failure as a lookup error', async () => {
  const r = await lookupWith(async () => {
    throw Object.assign(new Error('ENOTFOUND nx.test'), { code: 'ENOTFOUND' });
  }, 'nx.test');
  assert.equal((r.err as { code?: string })?.code, 'ENOTFOUND');
});

test('safeFetch rejects private-literal and non-http URLs before connecting', async () => {
  await assert.rejects(() => safeFetch('http://127.0.0.1/admin'), UnsafeUrlError);
  await assert.rejects(() => safeFetch('http://169.254.169.254/latest/meta-data'), UnsafeUrlError);
  await assert.rejects(() => safeFetch('http://[::1]/'), UnsafeUrlError);
  await assert.rejects(() => safeFetch('ftp://8.8.8.8/file'), UnsafeUrlError);
  await assert.rejects(() => safeFetch('http://localhost:4001/'), UnsafeUrlError);
});
