// Repository secret scanner for CI/precommit.
//
// The security docs promise that CI fails on committed credentials. This is a
// real, dependency-free check over tracked source files: it catches private
// keys and common provider tokens while ignoring test fixtures/docs/placeholders
// so it can run on every pull request without false positives.
//
// It also guards the storage plan's own credentials — the S3 keys for ParsPack /
// ArvanCloud and the upload.am tokens do NOT start with AKIA, so a literal value
// assigned to one of those variable names is flagged by name, as is a postgres
// URL with an inline password and a tracked `.env` file.
//
// Run: npm run lint:secrets
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SKIP = [
  /^package-lock\.json$/,
  /^docs\//,
  /^e2e\//,
  /\.test\.[cm]?[jt]sx?$/,
  /^scripts\/secret-scan\.mjs$/,
  /(^|\/)\.env\.example$/,
  /\.(png|jpe?g|webp|gif|ico|woff2?|ttf|otf|mp3|m4a|apk|aab|zip|gz|pdf|map)$/i,
];

const PATTERNS = [
  [/-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----/, 'private key block'],
  [/\bgh[pousr]_[A-Za-z0-9]{30,}\b/, 'GitHub token'],
  [/\bgithub_pat_[A-Za-z0-9_]{30,}\b/, 'GitHub fine-grained token'],
  [/\bAKIA[0-9A-Z]{16}\b/, 'AWS access key'],
  [/\bxox[baprs]-[A-Za-z0-9-]{20,}\b/, 'Slack token'],
  [/\bsk-[A-Za-z0-9]{32,}\b/, 'OpenAI-style secret key'],
  // Bearer tokens long enough to be a real API key (upload.am / admin scripts).
  [/\bBearer\s+(?!\$|\{)[A-Za-z0-9._~+/-]{30,}/, 'Bearer token'],
  // Provider hosts with embedded basic-auth credentials.
  [/\bhttps?:\/\/[^/\s:@]+:[^/\s@]{4,}@[^/\s]*(?:parspack\.net|arvanstorage\.ir|upload\.am|cloudydl\.com)/i, 'storage URL with inline credentials'],
];

// Postgres/MySQL/redis URL with an inline password. Loopback/docker-compose
// hosts are local development credentials and are allowed; a remote host with a
// literal password is a real finding.
const DB_URL = /\b(?:postgres(?:ql)?|mysql|redis):\/\/[^/\s:@]+:(?!\$)([^/\s@]{6,})@([^/\s:]+)/gi;
const LOCAL_DB_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]', 'db', 'postgres', 'host.docker.internal']);

// Literal values assigned to variable names that are secret by definition. The
// storage plan's keys never look like AKIA…, so the name is the reliable signal.
const SECRET_VAR_NAMES = [
  'KANZHE_BACKUP_KEY',
  'KANZHE_OFFSITE_KEY',
  'MEDIA_HOT_FTP_PASS',
  'MEDIA_MASTER_S3_ACCESS_KEY',
  'MEDIA_MASTER_S3_SECRET_KEY',
  'MEDIA_ARVAN_S3_ACCESS_KEY',
  'MEDIA_ARVAN_S3_SECRET_KEY',
  'MEDIA_COLD_UPLOADAM_TOKEN_ACC1',
  'MEDIA_COLD_UPLOADAM_TOKEN_ACC2',
  'MEDIA_COLD_UPLOADAM_TOKEN_ACC3',
];
const SECRET_ASSIGN = new RegExp(
  `\\b(${SECRET_VAR_NAMES.join('|')})\\s*[:=]\\s*['"]?(?!\\$|<|process\\.env|your[-_]|example|change[-_]?me|placeholder|dummy|xxx)([A-Za-z0-9/+_.-]{12,})`,
  'i',
);

/** Findings in one file's text: `{ line, kind }` (1-indexed line numbers). */
export function scanText(text) {
  const findings = [];
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    for (const [re, kind] of PATTERNS) {
      if (re.test(line)) findings.push({ line: i + 1, kind });
    }
    if (SECRET_ASSIGN.test(line)) findings.push({ line: i + 1, kind: 'secret env var literal' });
    for (const m of line.matchAll(DB_URL)) {
      const host = m[2].toLowerCase();
      if (!LOCAL_DB_HOSTS.has(host)) findings.push({ line: i + 1, kind: 'database URL with inline password' });
    }
  }
  return findings;
}

/** Tracked files that must never be committed (any `.env` other than the example). */
export function trackedEnvFiles(files) {
  return files.filter((f) => {
    const base = path.basename(f);
    return (base === '.env' || (base.startsWith('.env.') && base !== '.env.example')) && !base.endsWith('.example');
  });
}

function trackedFiles() {
  return execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8' }).split('\0').filter(Boolean);
}

export function scanRepo(files) {
  const findings = [];
  for (const file of trackedEnvFiles(files)) findings.push(`${file}:1: tracked .env file`);
  for (const file of files) {
    if (SKIP.some((re) => re.test(file))) continue;
    let text;
    try {
      const buf = readFileSync(file);
      if (buf.includes(0)) continue; // binary
      text = buf.toString('utf8');
    } catch { continue; }
    for (const f of scanText(text)) findings.push(`${file}:${f.line}: ${f.kind}`);
  }
  return findings;
}

const invokedDirectly = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (invokedDirectly) {
  const files = trackedFiles();
  const findings = scanRepo(files);
  if (findings.length > 0) {
    console.error(`secret-scan FAILED — ${findings.length} credential pattern(s):`);
    for (const f of findings) console.error(`  - ${f}`);
    process.exit(1);
  }
  console.log(`secret-scan OK — ${files.length} tracked files scanned, no credential patterns found.`);
}
