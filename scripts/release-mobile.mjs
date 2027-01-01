#!/usr/bin/env node
/**
 * Publish a new Android build: build → verify signature → upload → announce.
 *
 * Every step here used to be typed by hand, and each one had a way to go wrong
 * silently: an unsigned APK that will not install, a partial upload (68 MB over
 * a flaky link once left the CDN serving a truncated file), a version bump that
 * never reached the app, or the wrong file replacing the good one. This script
 * makes the chain one command and refuses to publish anything it cannot verify:
 *
 *   1. gradle assembleRelease (per-ABI splits + universal, release keystore);
 *   2. `apksigner verify` on every artifact — a bad signature stops the run;
 *   3. sha256 + size of each file, checked again on the server after upload;
 *   4. release.json written next to the APKs, which the API serves at
 *      `/api/v1/app/release` and the app reads to show «نسخهٔ تازه موجود است».
 *
 * Usage:
 *   node scripts/release-mobile.mjs --notes "رفع باگ پلیر" [--skip-build]
 *                                   [--no-upload] [--dry-run]
 *
 * Required env for signing — stored in the operator secret store outside the repo:
 *   KANZHE_RELEASE_STORE_FILE / _STORE_PASSWORD / _KEY_ALIAS / _KEY_PASSWORD
 * Required env for publishing:
 *   DEPLOY_HOST (default root@193.151.152.85), DEPLOY_DIR (/music/downloads),
 *   CDN_BASE (default https://kanzhe.ir/downloads)
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, existsSync, statSync } from 'node:fs';
import { join, basename } from 'node:path';

import { fileURLToPath } from 'node:url';

// `new URL(...).pathname` is percent-encoded and keeps a leading slash on
// Windows (`/C:/…`); fileURLToPath returns the real filesystem path.
const ROOT = fileURLToPath(new URL('..', import.meta.url)).replace(/[\\/]$/, '');
const ANDROID_DIR = join(ROOT, 'apps/mobile/android');
const OUT_DIR = join(ANDROID_DIR, 'app/build/outputs/apk/release');
const AAB_DIR = join(ANDROID_DIR, 'app/build/outputs/bundle/release');
const APP_JSON = join(ROOT, 'apps/mobile/app.json');

const args = process.argv.slice(2);
const has = (flag) => args.includes(flag);
const value = (flag, fallback) => {
  const i = args.indexOf(flag);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};

const DEPLOY_HOST = process.env.DEPLOY_HOST || 'root@193.151.152.85';
const DEPLOY_DIR = process.env.DEPLOY_DIR || '/music/downloads';
// The Iranian CDN caches an object and ignores the query string, so a rebuilt APK
// at the same path keeps serving the previous version there. The origin domain is
// always fresh (and is the brand's own host), so it is the download base now; the
// CDN stays in front of the catalogue media, not the installer.
const CDN_BASE = process.env.CDN_BASE || 'https://kanzhe.ir/downloads';
const NOTES = value('--notes', '');
/** Where the API reads release.json from (host path of its read-only /media mount). */
const RELEASE_META_DIR = process.env.RELEASE_META_DIR || '/music/media';
const SKIP_BUILD = has('--skip-build');
const NO_UPLOAD = has('--no-upload');
const DRY = has('--dry-run');

function run(cmd, cmdArgs, opts = {}) {
  // `.bat` shims cannot be spawned directly on Windows — execFileSync fails with
  // EINVAL — so the SDK wrappers go through the shell, with quoted arguments.
  const bat = /\.(bat|cmd)$/i.test(cmd);
  const argv = bat ? cmdArgs.map((a) => (/\s/.test(a) ? `"${a}"` : a)) : cmdArgs;
  return execFileSync(cmd, argv, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    shell: bat,
    ...opts,
  });
}

function sh(command) {
  return run('bash', ['-lc', command]);
}

function sdkTool(name) {
  const home = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT || `${process.env.LOCALAPPDATA}/Android/Sdk`;
  const buildTools = process.env.ANDROID_BUILD_TOOLS || '35.0.0';
  const exe = process.platform === 'win32'
    ? (name.startsWith('apksigner') ? `${name}.bat` : `${name}.exe`)
    : name;
  const path = `${home}/build-tools/${buildTools}/${exe}`;
  if (!existsSync(path)) throw new Error(`ابزار اندروید پیدا نشد: ${path}`);
  return path;
}

function sha256(file) {
  return createHash('sha256').update(readFileSync(file)).digest('hex');
}

const appJson = JSON.parse(readFileSync(APP_JSON, 'utf8')).expo;
const versionName = appJson.version;
const versionCode = appJson.android.versionCode;
console.log(`\n📦 Kanzhe ${versionName} (${versionCode})`);

if (!SKIP_BUILD) {
  console.log('• gradle assembleRelease…');
  const env = { ...process.env };
  if (!env.KANZHE_RELEASE_STORE_FILE) throw new Error('KANZHE_RELEASE_STORE_FILE تنظیم نشده — امضا بدون کلید ممکن نیست');
  // pipefail: without it a failing gradle piped through tail exits 0 and the
  // release continues until it trips over a missing APK; chmod +x: git stores
  // gradlew 644, so a fresh Linux checkout/runner cannot execute it.
  sh(`set -o pipefail; cd "${ANDROID_DIR}" && chmod +x gradlew && ./gradlew assembleRelease --console=plain 2>&1 | tail -n 60`);
}

// Immutable, version-addressed artifacts: a stable filename rewritten in place
// made caches and in-flight downloads race a newer build. The release metadata
// points at these names; old versions stay downloadable for rollback.
const versionSlug = `${versionCode}-${versionName.replace(/[^0-9A-Za-z._-]/g, '_')}`;
const artifacts = [
  { kind: 'arm64', file: join(OUT_DIR, 'app-arm64-v8a-release.apk'), remote: `kanzhe-mobile-${versionSlug}-arm64.apk`, alias: 'kanzhe-mobile.apk' },
  { kind: 'armv7', file: join(OUT_DIR, 'app-armeabi-v7a-release.apk'), remote: `kanzhe-mobile-${versionSlug}-v7a.apk`, alias: 'kanzhe-mobile-v7a.apk' },
  { kind: 'universal', file: join(OUT_DIR, 'app-universal-release.apk'), remote: `kanzhe-mobile-${versionSlug}-universal.apk`, alias: 'kanzhe-mobile-universal.apk' },
];

const apksigner = sdkTool('apksigner');
const aapt = sdkTool('aapt');
// Pinned release-certificate identity. A valid but unexpected key would let a
// different signer publish an "update" the installed app cannot upgrade over.
const EXPECTED_SIGNER_SHA256 = 'd46bc3ed43262d7c0a4dd8b6a83b72ece9d2185ecbb16f0c6b7a7d567cfd0e48';
for (const a of artifacts) {
  if (!existsSync(a.file)) throw new Error(`فایل ساخته نشد: ${a.file}`);
  // A signature that does not verify installs on some devices and hangs on
  // others; refuse to publish rather than find out in the field.
  const out = run(apksigner, ['verify', '--print-certs', a.file]);
  if (!/Signer #1 certificate DN/.test(out)) throw new Error(`امضای ${basename(a.file)} معتبر نیست`);
  const fingerprint = out.match(/Signer #1 certificate SHA-256 digest:\s*([0-9a-f]{64})/i)?.[1]?.toLowerCase();
  if (fingerprint !== EXPECTED_SIGNER_SHA256) {
    throw new Error(`Signer ${basename(a.file)} با کلید انتشار پین‌شده نمی‌خواند: ${fingerprint ?? 'unknown'}`);
  }
  const badging = run(aapt, ['dump', 'badging', a.file]);
  const expectedIdentity = `package: name='ir.kanzhe.app' versionCode='${versionCode}' versionName='${versionName}'`;
  if (!badging.includes(expectedIdentity)) {
    throw new Error(`هویت APK (${basename(a.file)}) با app.json نمی‌خواند؛ انتظار: ${expectedIdentity}`);
  }
  a.bytes = statSync(a.file).size;
  a.sha256 = sha256(a.file);
  console.log(`• ${a.kind.padEnd(9)} ${(a.bytes / 1024 / 1024).toFixed(1)}MB  ${a.sha256.slice(0, 12)}…`);
}

const aabFile = join(AAB_DIR, 'app-release.aab');
const hasAab = existsSync(aabFile);
const aabRemote = `kanzhe-mobile-${versionSlug}.aab`;
let aabBytes = 0;
let aabSha = '';
if (hasAab) {
  aabBytes = statSync(aabFile).size;
  aabSha = sha256(aabFile);
  console.log(`• aab       ${(aabBytes / 1024 / 1024).toFixed(1)}MB  ${aabSha.slice(0, 12)}…`);
}

const release = {
  versionCode,
  versionName,
  apkUrl: `${CDN_BASE}/${artifacts[0].remote}`,
  apkUrl32: `${CDN_BASE}/${artifacts[1].remote}`,
  apkUrlUniversal: `${CDN_BASE}/${artifacts[2].remote}`,
  ...(hasAab ? { aabUrl: `${CDN_BASE}/${aabRemote}` } : {}),
  sha256: artifacts[0].sha256,
  sizeBytes: artifacts[0].bytes,
  notes: NOTES || null,
  publishedAt: new Date().toISOString(),
};

if (DRY || NO_UPLOAD) {
  console.log('\n(بدون آپلود) فایل release.json که نوشته می‌شد:');
  console.log(JSON.stringify(release, null, 2));
  process.exit(0);
}

// Upload each artifact with retries, and verify the hash ON THE SERVER: the
// transfer is the step that silently truncated a file before.
for (const a of artifacts) {
  const remoteTmp = `${DEPLOY_DIR}/${a.remote}.tmp`;
  // Idempotent release: if the server already holds these exact bytes, re-sending
  // a 60 MB universal APK over a slow link is pure risk — one transient scp error
  // then reports a failed release for a build that is already live.
  try {
    const have = sh(`ssh -o BatchMode=yes ${DEPLOY_HOST} "sha256sum ${DEPLOY_DIR}/${a.remote} 2>/dev/null || true"`)
      .trim().split(/\s+/)[0];
    if (have && have === a.sha256) {
      console.log(`• ${a.kind} از قبل روی سرور است ✓`);
      continue;
    }
  } catch {
    /* remote check is an optimisation; fall through to a real upload */
  }
  let ok = false;
  for (let attempt = 1; attempt <= 4 && !ok; attempt += 1) {
    try {
      // Windows paths arrive with backslashes from execFileSync; the remote
      // copy command runs through bash, where they would be treated as escapes.
      const localFile = a.file.replace(/\\/g, '/');
      sh(`scp -o ConnectTimeout=40 -o BatchMode=yes -o ServerAliveInterval=15 "${localFile}" ${DEPLOY_HOST}:${remoteTmp}`);
      const remoteHash = sh(`ssh -o BatchMode=yes ${DEPLOY_HOST} "sha256sum ${remoteTmp}"`).trim().split(/\s+/)[0];
      if (remoteHash === a.sha256) {
        sh(`ssh -o BatchMode=yes ${DEPLOY_HOST} "mv ${remoteTmp} ${DEPLOY_DIR}/${a.remote}"`);
        ok = true;
        console.log(`• آپلود ${a.kind} ✓`);
      } else {
        console.warn(`• آپلود ${a.kind} ناقص (تلاش ${attempt})`);
      }
    } catch (err) {
      console.warn(`• آپلود ${a.kind} خطا (تلاش ${attempt}): ${err.message.split('\n')[0]}`);
    }
  }
  if (!ok) throw new Error(`آپلود ${a.kind} بعد از ۴ تلاش کامل نشد`);
}

if (hasAab) {
  const remoteTmp = `${DEPLOY_DIR}/${aabRemote}.tmp`;
  let have = '';
  try {
    have = sh(`ssh -o BatchMode=yes ${DEPLOY_HOST} "sha256sum ${DEPLOY_DIR}/${aabRemote} 2>/dev/null || true"`).trim().split(/\s+/)[0];
  } catch { /* fall through to upload */ }
  if (have && have === aabSha) {
    console.log('• aab از قبل روی سرور است ✓');
  } else {
    let ok = false;
    const localAab = aabFile.replace(/\\/g, '/');
    for (let attempt = 1; attempt <= 4 && !ok; attempt += 1) {
      try {
        sh(`scp -o ConnectTimeout=40 -o BatchMode=yes -o ServerAliveInterval=15 "${localAab}" ${DEPLOY_HOST}:${remoteTmp}`);
        const remoteHash = sh(`ssh -o BatchMode=yes ${DEPLOY_HOST} "sha256sum ${remoteTmp}"`).trim().split(/\s+/)[0];
        if (remoteHash === aabSha) {
          sh(`ssh -o BatchMode=yes ${DEPLOY_HOST} "mv ${remoteTmp} ${DEPLOY_DIR}/${aabRemote}"`);
          ok = true;
          console.log('• آپلود aab ✓');
        }
      } catch (err) {
        console.warn(`• آپلود aab خطا (تلاش ${attempt}): ${err.message.split('\n')[0]}`);
      }
    }
    if (!ok) throw new Error('آپلود aab بعد از ۴ تلاش کامل نشد');
  }
}

// Stable alias names (used by /install, the footer and older links) are hard
// links to the versioned artifacts in the same directory: no extra disk space,
// and the alias always points at the exact bytes just verified. `ln -f` replaces
// an existing file or symlink atomically on the server filesystem.
const aliasLinks = artifacts.map((a) => `ln -f '${DEPLOY_DIR}/${a.remote}' '${DEPLOY_DIR}/${a.alias}'`).join(' && ')
  + (hasAab ? ` && ln -f '${DEPLOY_DIR}/${aabRemote}' '${DEPLOY_DIR}/kanzhe-mobile.aab'` : '');
sh(`ssh -o BatchMode=yes ${DEPLOY_HOST} "set -e; ${aliasLinks}"`);
console.log('• aliasهای ثابت به‌روز شدند');

// Publish the metadata last: the app only announces a build that is fully there.
writeFileSync(join(ROOT, 'release.json'), JSON.stringify(release, null, 2));
// Publish metadata atomically: readers must see either the previous complete
// JSON or this complete JSON, never a half-written file.
sh(`scp -o BatchMode=yes "${join(ROOT, 'release.json').replace(/\\/g, '/')}" ${DEPLOY_HOST}:${DEPLOY_DIR}/release.json.tmp`);
sh(`ssh -o BatchMode=yes ${DEPLOY_HOST} "mv ${DEPLOY_DIR}/release.json.tmp ${DEPLOY_DIR}/release.json && mkdir -p ${RELEASE_META_DIR} && cp ${DEPLOY_DIR}/release.json ${RELEASE_META_DIR}/release.json.tmp && mv ${RELEASE_META_DIR}/release.json.tmp ${RELEASE_META_DIR}/release.json"`);

console.log(`\n✅ ${versionName} منتشر شد — ${release.apkUrl}`);
