import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MAX_ROUTING_HOSTS, parseMediaRoutingHosts } from './media-routing';

test('parseMediaRoutingHosts accepts a bare CDN hostname', () => {
  const parsed = parseMediaRoutingHosts(['cdn.example.com']);
  assert.deepEqual(parsed, { ok: true, hosts: ['cdn.example.com'] });
});

test('parseMediaRoutingHosts accepts an empty table (nothing is proxied)', () => {
  assert.deepEqual(parseMediaRoutingHosts([]), { ok: true, hosts: [] });
});

test('parseMediaRoutingHosts keeps order across several hosts', () => {
  const parsed = parseMediaRoutingHosts(['a.example.com', 'b.example.org', 'media.example.net']);
  assert.deepEqual(parsed, { ok: true, hosts: ['a.example.com', 'b.example.org', 'media.example.net'] });
});

test('parseMediaRoutingHosts rejects a scheme, a path, a port and uppercase', () => {
  // Each of these would compile to a value that can never equal a request's
  // `Host` header, so it is refused instead of normalised behind the operator.
  for (const bad of ['https://x', 'x/y', 'X', 'cdn.example.com:443', 'cdn.example.com/', '?x', 'x y', '.x', 'x.', 'x..y', '']) {
    const parsed = parseMediaRoutingHosts([bad]);
    assert.equal(parsed.ok, false, `expected "${bad}" to be rejected`);
  }
  // 254 characters is over the DNS limit even though every label is legal.
  const tooLong = `${'a'.repeat(63)}.${'b'.repeat(63)}.${'c'.repeat(63)}.${'d'.repeat(62)}`;
  assert.equal(tooLong.length, 254);
  assert.equal(parseMediaRoutingHosts([tooLong]).ok, false);
});

test('parseMediaRoutingHosts rejects a duplicate entry', () => {
  const parsed = parseMediaRoutingHosts(['cdn.example.com', 'cdn.example.com']);
  assert.equal(parsed.ok, false);
  assert.match(parsed.ok === false ? parsed.error : '', /duplicate/);
});

test('parseMediaRoutingHosts caps the table at fifty hosts', () => {
  const many = Array.from({ length: MAX_ROUTING_HOSTS }, (_, i) => `h${i}.example.com`);
  assert.equal(parseMediaRoutingHosts(many).ok, true);
  const oneMore = [...many, 'extra.example.com'];
  const parsed = parseMediaRoutingHosts(oneMore);
  assert.equal(parsed.ok, false);
  assert.match(parsed.ok === false ? parsed.error : '', /at most 50/);
});

test('parseMediaRoutingHosts rejects a non-array and non-string entries', () => {
  for (const bad of [undefined, null, 'cdn.example.com', { hosts: ['cdn.example.com'] }, 42]) {
    assert.equal(parseMediaRoutingHosts(bad).ok, false);
  }
  assert.equal(parseMediaRoutingHosts(['ok.example.com', 7]).ok, false);
});

test('parseMediaRoutingHosts trims surrounding whitespace', () => {
  assert.deepEqual(parseMediaRoutingHosts(['  cdn.example.com  ']), { ok: true, hosts: ['cdn.example.com'] });
});
