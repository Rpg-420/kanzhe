import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { checkedTarget, publicAddress, guardedRequest } from './safe-transport.mjs';

test('relay refuses private/reserved targets and nondefault ports', () => {
  for (const ip of ['127.0.0.1', '10.0.0.1', '169.254.169.254', '::1', '::ffff:127.0.0.1', '::ffff:8.8.8.8', '64:ff9b:1::1', '2002:7f00:1::', 'fc00::1', 'fec0::1']) assert.equal(publicAddress(ip), false, ip);
  for (const ip of ['8.8.8.8', '1.1.1.1', '2606:4700:4700::1111']) assert.equal(publicAddress(ip), true, ip);
  assert.equal(checkedTarget('https://8.8.8.8/audio', () => true).hostname, '8.8.8.8');
  for (const url of ['http://127.0.0.1/a', 'https://api.example:8443/a', 'file:///etc/passwd', 'https://u:p@api.example/a']) assert.throws(() => checkedTarget(url, () => true));
});
test('each redirect is checked before any next socket is opened', async () => {
  let requests = 0;
  const transport = (_target, _opts, receive) => {
    requests += 1;
    const request = new EventEmitter();
    request.end = () => receive({ statusCode: 302, headers: { location: 'http://127.0.0.1/private' }, destroy() {} });
    return request;
  };
  await assert.rejects(() => guardedRequest('https://api.example/a', {}, undefined, () => true, transport), /disallowed/);
  assert.equal(requests, 1);
});
