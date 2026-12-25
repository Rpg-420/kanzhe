/**
 * DB-free tests for broadcast copy rendering and the IPPanel bulk-SMS call.
 * No route or database connection is touched.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderBroadcastBody } from './broadcast-admin';
import { sendBulkSms, smsBulkConfigured } from './sms';

test('renderBroadcastBody replaces name placeholders and falls back for empty names', () => {
  assert.equal(renderBroadcastBody('سلام {{name}}، خبر تازه داریم', 'سارا'), 'سلام سارا، خبر تازه داریم');
  assert.equal(renderBroadcastBody('سلام {{ name }}!', '  علی  '), 'سلام علی!');
  assert.equal(renderBroadcastBody('{{name}} و {{NAME}}', 'مینا'), 'مینا و مینا');
  assert.equal(renderBroadcastBody('سلام {{name}}', null), 'سلام دوست عزیز');
  assert.equal(renderBroadcastBody('سلام {{name}}', '   '), 'سلام دوست عزیز');
  assert.equal(renderBroadcastBody('بدون متغیر', 'سارا'), 'بدون متغیر');
});

test('smsBulkConfigured only needs an API key and a sending line', () => {
  assert.equal(smsBulkConfigured({ IPPANEL_API_KEY: 'k', IPPANEL_FROM_NUMBER: '+983000' } as NodeJS.ProcessEnv), true);
  assert.equal(smsBulkConfigured({ IPPANEL_API_KEY: 'k' } as NodeJS.ProcessEnv), false);
  assert.equal(smsBulkConfigured({ IPPANEL_FROM_NUMBER: '+983000' } as NodeJS.ProcessEnv), false);
  assert.equal(smsBulkConfigured({ IPPANEL_API_KEY: 'k', IPPANEL_FROM_NUMBER: '+983000', IPPANEL_PATTERN_CODE: '' } as NodeJS.ProcessEnv), true);
});

test('sendBulkSms posts a webservice request with normalized, de-duplicated recipients', async () => {
  const calls: Array<{ url: string; body: Record<string, unknown>; auth: string | null }> = [];
  const fakeFetch = (async (url: string | URL | Request, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    calls.push({
      url: String(url),
      body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>,
      auth: headers.get('Authorization'),
    });
    return new Response(JSON.stringify({ data: { message_outbox_ids: ['42'] }, meta: { status: true } }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch;

  const settings = { apiKey: 'test-key', patternCode: '', fromNumber: '+983000', baseUrl: 'https://sms.example' };
  const out = await sendBulkSms('تخفیف ویژه', ['09121234567', '+989121234567', 'bad'], settings, fakeFetch);

  assert.deepEqual(out, { ok: true, outboxId: '42' });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://sms.example/api/send');
  assert.equal(calls[0].auth, 'test-key');
  assert.deepEqual(calls[0].body, {
    sending_type: 'webservice',
    from_number: '+983000',
    message: 'تخفیف ویژه',
    params: { recipients: ['+989121234567'] },
  });
});

test('sendBulkSms refuses invalid input and provider rejection', async () => {
  const settings = { apiKey: 'k', patternCode: '', fromNumber: '+983000', baseUrl: 'https://sms.example' };
  const neverCalled = (async () => {
    throw new Error('should not be called');
  }) as typeof fetch;

  assert.equal((await sendBulkSms('   ', ['09121234567'], settings, neverCalled)).ok, false);
  assert.equal((await sendBulkSms('سلام', ['not-a-phone'], settings, neverCalled)).ok, false);
  assert.equal((await sendBulkSms('سلام', ['09121234567'], { ...settings, apiKey: '' }, neverCalled)).ok, false);

  const rejecting = (async () =>
    new Response(JSON.stringify({ data: null, meta: { status: false, message: 'موجودی کافی نیست' } }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    })) as typeof fetch;
  const out = await sendBulkSms('سلام', ['09121234567'], settings, rejecting);
  assert.deepEqual(out, { ok: false, error: 'موجودی کافی نیست' });
});
