import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assertPublicUrl, isPrivateOrReservedIp, UnsafeUrlError } from './url-guard';

test('isPrivateOrReservedIp blocks loopback, private, link-local and reserved ranges', () => {
  const blocked = [
    '127.0.0.1', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.1.1',
    '169.254.169.254', '100.64.0.1', '0.0.0.0', '224.0.0.1',
    '192.0.2.10', '198.18.0.1', '198.51.100.7', '203.0.113.9',
    '::1', '::', 'fc00::1', 'fd12:3456::1', 'fe80::1', '::ffff:10.0.0.1',
    // Every textual spelling of an IPv4-mapped loopback/private address.
    '::ffff:127.0.0.1', '::ffff:7f00:1', '::ffff:192.168.0.1', '::ffff:c0a8:1',
    // NAT64, 6to4 and Teredo embed an IPv4 target that must be checked.
    '64:ff9b::7f00:1', '64:ff9b::127.0.0.1', '2002:7f00:0001::1', '2001::1',
    '2001:db8::1', 'ff02::1', '100::1',
  ];
  for (const ip of blocked) assert.equal(isPrivateOrReservedIp(ip), true, ip);

  const allowed = ['8.8.8.8', '1.1.1.1', '93.184.216.34', '2001:4860:4860::8888', '2606:4700::1111', '2a03:2880::1'];
  for (const ip of allowed) assert.equal(isPrivateOrReservedIp(ip), false, ip);

  assert.equal(isPrivateOrReservedIp('example.com'), false); // not an address
});

test('assertPublicUrl rejects non-public and non-http targets', async () => {
  const targets = [
    'not a url',
    'file:///etc/passwd',
    'ftp://example.com/x',
    'http://localhost/admin',
    'http://metadata.localhost/',
    'http://127.0.0.1:8080/',
    'http://10.0.0.5/',
    'http://169.254.169.254/latest/meta-data',
    'http://[::1]/',
    'http://[::ffff:7f00:1]/',
    'http://[64:ff9b::7f00:1]/',
    'http://[2002:7f00:1::1]/',
    'http://user:pass@192.168.0.1/',
  ];
  for (const target of targets) {
    await assert.rejects(assertPublicUrl(target), UnsafeUrlError, target);
  }
});

test('assertPublicUrl allows a public literal address', async () => {
  const url = await assertPublicUrl('https://93.184.216.34/audio.mp3');
  assert.equal(url.hostname, '93.184.216.34');
});
