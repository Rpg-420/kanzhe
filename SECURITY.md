# Security Policy

## در گزارش آسیبپذیری

<div dir="rtl">

لطفاً آسیبپذیری را بهصورت public در Issue نگذارید — به owner ایمیل بزنید (آدرس در پروفایل گیتهاب). حداکثر ۷۲ ساعت پاسخ میدهیم و پس از رفع، اعتبار شما در RELEASES ذکر میشود.

</div>

Please report vulnerabilities privately to the owner (see GitHub profile) —
not as a public issue. Response within 72h; credit in release notes after the fix.

## Known-by-design notes

- The server intentionally stores **stream URLs pointing to third-party hosts**;
  it streams nothing itself for remote sources (local imports stream via
  `/api/v1/media/:slug` with Range support).
- Sessions are 32-byte random tokens, stored SHA-256-hashed; passwords use
  scrypt with per-user salt.
- Admin routes are role-gated server-side; the web admin page is a view, not
  the gate. Bot API keys authenticate as `bot` and are constrained by their own
  scopes — a key never inherits its owner's role.
- Backups are encrypted with AES-256-GCM when `KANZHE_BACKUP_KEY` is set. Without
  a key the snapshot omits `passwordHash` and is marked `restorable: false`;
  sessions, API-key hashes and plaintext webhook secrets are never included.
- Webhook payloads are signed as `sha256=<hex>`; rotate a leaked secret with
  `POST /api/v1/admin/webhooks/:id/rotate-secret`.
- The stream proxy is bounded (concurrent streams, bytes per stream, idle
  timeout) and every upstream URL, including redirects, passes the SSRF guard.
- No secrets belong in the repo — CI fails on usage, `.env.example` carries
  placeholders only.
