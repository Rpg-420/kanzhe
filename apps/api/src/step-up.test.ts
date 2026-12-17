import assert from 'node:assert/strict';
import test from 'node:test';
import { hashPassword } from './auth';
import { stepUpValid, type StepUpRecord } from './step-up';
import { generateTotpSecret, totpCode } from './totp';

const secret = generateTotpSecret();

async function record(): Promise<StepUpRecord> {
  return {
    passwordHash: await hashPassword('correct horse battery staple'),
    totpSecret: secret,
    totpEnabled: true,
  };
}

test('step-up accepts the current password', async () => {
  assert.equal(await stepUpValid({ password: 'correct horse battery staple' }, await record()), true);
});

test('step-up rejects a wrong password and non-string input', async () => {
  const r = await record();
  assert.equal(await stepUpValid({ password: 'wrong' }, r), false);
  assert.equal(await stepUpValid({ password: 123 }, r), false);
  assert.equal(await stepUpValid(null, r), false);
});

test('step-up accepts a current TOTP code only when 2FA is enabled', async () => {
  const code = totpCode(secret);
  const r = await record();
  assert.equal(await stepUpValid({ code }, r), true);
  assert.equal(await stepUpValid({ code }, { ...r, totpEnabled: false }), false);
  assert.equal(await stepUpValid({ code: '000000' }, r), false);
});

test('step-up rejects a missing user record', async () => {
  assert.equal(await stepUpValid({ password: 'anything' }, null), false);
});

test('step-up refuses a TOTP code whose step was already spent', async () => {
  const code = totpCode(secret);
  const r = await record();
  const { matchTotpStep } = await import('./totp');
  const step = matchTotpStep(code, secret);
  assert.ok(step !== null);
  assert.equal(await stepUpValid({ code }, { ...r, totpLastStep: step }), false);
  const { stepUpResult } = await import('./step-up');
  const result = await stepUpResult({ code }, r);
  assert.deepEqual(result, { ok: true, totpStep: step });
});
