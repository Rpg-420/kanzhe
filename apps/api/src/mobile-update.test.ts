import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MAX_UPDATE_MESSAGE,
  parseMobileAppConfig,
  parseMobileChannel,
  publicUpdatePolicy,
  validateMobileAppInput,
} from './lib/mobile-update';

test('parseMobileChannel accepts only beta and falls back to stable', () => {
  assert.equal(parseMobileChannel('beta'), 'beta');
  assert.equal(parseMobileChannel('stable'), 'stable');
  assert.equal(parseMobileChannel('nightly'), 'stable');
  assert.equal(parseMobileChannel(undefined), 'stable');
});

test('parseMobileAppConfig gives an old row safe policy defaults', () => {
  const parsed = parseMobileAppConfig({
    versionCode: 12,
    versionName: '1.2.0',
    minSupportedVersionCode: 10,
    downloadUrl: 'https://kanzhe.ir/downloads/kanzhe-mobile.apk',
    releaseNotes: 'رفع اشکال',
  });
  assert.ok(parsed);
  assert.equal(parsed.channel, 'stable');
  assert.equal(parsed.forceUpdate, false);
  assert.equal(parsed.updateMessage, '');
  assert.equal(parsed.minSupportedVersionCode, 10);
});

test('parseMobileAppConfig clamps a minimum above the latest version and rejects junk', () => {
  const parsed = parseMobileAppConfig({ versionCode: 5, versionName: '1.0.5', minSupportedVersionCode: 9 });
  assert.ok(parsed);
  assert.equal(parsed.minSupportedVersionCode, 5);
  assert.equal(parseMobileAppConfig({ versionCode: 0, versionName: 'x' }), null);
  assert.equal(parseMobileAppConfig({ versionCode: 5, versionName: ' ' }), null);
  assert.equal(parseMobileAppConfig(null), null);
});

test('validateMobileAppInput accepts a full policy payload and trims strings', () => {
  const out = validateMobileAppInput({
    versionCode: 20,
    versionName: '  2.0.0  ',
    minSupportedVersionCode: 15,
    downloadUrl: ' https://kanzhe.ir/downloads/app.apk ',
    releaseNotes: '  یادداشت  ',
    channel: 'beta',
    forceUpdate: true,
    updateMessage: '  لطفاً به‌روزرسانی کنید  ',
  });
  assert.ok(out.ok);
  assert.equal(out.value.versionCode, 20);
  assert.equal(out.value.versionName, '2.0.0');
  assert.equal(out.value.downloadUrl, 'https://kanzhe.ir/downloads/app.apk');
  assert.equal(out.value.channel, 'beta');
  assert.equal(out.value.forceUpdate, true);
  assert.equal(out.value.updateMessage, 'لطفاً به‌روزرسانی کنید');
});

test('validateMobileAppInput defaults the policy when omitted', () => {
  const out = validateMobileAppInput({
    versionCode: 3,
    versionName: '1.0.3',
    downloadUrl: 'https://kanzhe.ir/app.apk',
  });
  assert.ok(out.ok);
  assert.equal(out.value.channel, 'stable');
  assert.equal(out.value.forceUpdate, false);
  assert.equal(out.value.updateMessage, '');
  assert.equal(out.value.minSupportedVersionCode, 1);
});

test('validateMobileAppInput rejects invalid policy fields', () => {
  const base = { versionCode: 3, versionName: '1.0.3', downloadUrl: 'https://kanzhe.ir/app.apk' };
  assert.equal(validateMobileAppInput({ ...base, channel: 'nightly' }).ok, false);
  assert.equal(validateMobileAppInput({ ...base, forceUpdate: 'yes' }).ok, false);
  assert.equal(validateMobileAppInput({ ...base, updateMessage: 42 }).ok, false);
  assert.equal(validateMobileAppInput({ ...base, minSupportedVersionCode: 4 }).ok, false);
  assert.equal(validateMobileAppInput({ ...base, downloadUrl: 'ftp://kanzhe.ir/app.apk' }).ok, false);
});

test('updateMessage is capped at the column budget', () => {
  const out = validateMobileAppInput({
    versionCode: 3,
    versionName: '1.0.3',
    downloadUrl: 'https://kanzhe.ir/app.apk',
    updateMessage: 'ب'.repeat(MAX_UPDATE_MESSAGE + 50),
  });
  assert.ok(out.ok);
  assert.equal(out.value.updateMessage.length, MAX_UPDATE_MESSAGE);
});

test('publicUpdatePolicy answers defaults for a missing config', () => {
  assert.deepEqual(publicUpdatePolicy(null), {
    channel: 'stable',
    forceUpdate: false,
    updateMessage: '',
    minSupportedVersionCode: 1,
  });
  const policy = publicUpdatePolicy({ versionCode: 7, versionName: '1.0.7', downloadUrl: 'https://x.test/a.apk', releaseNotes: '', channel: 'beta', forceUpdate: true, updateMessage: 'مهم', minSupportedVersionCode: 5 });
  assert.equal(policy.channel, 'beta');
  assert.equal(policy.forceUpdate, true);
  assert.equal(policy.minSupportedVersionCode, 5);
});
