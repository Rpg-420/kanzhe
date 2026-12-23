# جزئیات تخصصی و دفتر پوشش ممیزی

گزارش‌های زیر به زبان انگلیسی‌اند و ورودی بازبینی تخصصی محسوب می‌شوند. جمع‌بندی نهایی و درجهٔ تأیید در گزارش فارسی آمده است. «Fully read» سطح پوشش متن در دفتر ممیز است، نه تضمین نبود باگ و نه آزمون اجرایی.

## اصلاحات ممیز اصلی نسبت به گزارش خام

- ادعای Infra دربارهٔ شکست قطعی تست Login به علت استفادهٔ دوباره از کد Enrollment تأیید نمی‌شود: Login فعلی `verifyTotp` را بدون lastStep فراخوانی می‌کند و بازپخش همان کد در پروب موفق شد. تست ۲FA والد نیز عبور کرد. نقص اصلی، نبود مصرف یک‌بار کد در Login است، نه اثبات Flaky ناشی از Replay Guard همین مسیر.
- Parent تابع Restore واقعی را روی دیتابیس مستقل اجرا کرد: `P2003 / TrackArtist_trackId_fkey`. این یافته دیگر فقط اثبات ترتیب ایستا نیست؛ Rollback تراکنش API نیز با صفر باقی‌مانده تأیید شد.
- Parent کلاس Recorder واقعی با Permission Promise ساختگی را اجرا کرد: پس از Dispose و سپس Resolve، ضبط شروع شد و Track متوقف نشده بود. میکروفن واقعی باز نشد.
- Parent PlayerEngine واقعی را اجرا کرد: صف نمایشی A,C,B بود ولی Next به B رفت. Client واقعی هم HTML 200 را موفق/null شمرد.
- Parent پروب‌های API امنیت را مستقلاً دوباره اجرا کرد؛ نتایج در `api-security-probes.log` است. این Fixtureها معادل بهره‌برداری Production نیستند.
- فایل‌هایی که در Ledger ممیز وجود دارند ولی در موجودی اولیهٔ Git نبودند، در شمار پوشش کلی وارد نشده‌اند. فایل‌های Binary/Generated/Inventory از Full Read جدا شده‌اند. فایل کاملاً خوانده‌شده نزد یک ممیز ممکن است نزد ممیز دیگر Unread باشد؛ CSV نتیجهٔ Union بدون دوباره‌شماری است.
- State-CI، iOS/Android و UX بصری با موفقیت TypeScript یا یک نمونه پخش سالم نتیجه‌گیری نشده‌اند. تمام ادعاهای Native فعلاً ایستا هستند.

---

## api-security-review

# API authentication/security/core audit — current working tree

Read-only audit of `/media/ahmad/Data/mymusic`; no repository writes, staging, installs, builds, root tests, production calls, or real DB operations. No secrets/.env/مخزن رمز محرمانهٔ بیرون از مخزن or blocked AGENTS.md read. No P0 substantiated. All paths below are relative to `apps/api/src` unless stated otherwise.

## BUGS / ISSUES (priority order)

### P1 — Anonymous public-profile response leaks editor invite codes
**Evidence:** `users.ts:183-200,202-211` includes the entire Playlist scalar row and returns `playlists` unchanged; `routes.ts:1543-1560` consumes `inviteCode` to grant `inviteRole` membership. Unlike `routes.ts:1294-1320`, this route does not select away invite fields.
**Repro/impact:** GET `/users/:ownerId` anonymously for a public playlist with an editor invite, then POST `/playlists/join` from an ordinary account using that code: unauthorized playlist modification. Profile visibility does not prevent it.
**Fix:** explicit public playlist select/DTO excluding inviteCode/inviteRole on every response.
**Confidence:** reproduced real Fastify handlers with in-memory Prisma fixtures: anonymous 200, invite present. No live DB used.

### P1 — Backup restore inserts credits before their parent tracks
**Evidence:** `backup.ts:42-48` orders TrackArtist before Track; restore iterates that order at `534-543`. Prisma schema `apps/api/prisma/schema.prisma:125-129` requires TrackArtist.trackId → Track.id. Tests `backup.test.ts:52-60` omit this edge; integration test `backup.integration.test.ts:98-103` re-inserts only tracks, not a full restore.
**Repro/impact:** restore any backup containing trackArtists into an empty database: FK violation/transaction rollback; replace deletion also processes tracks before credits (cascades), then recreation still fails.
**Fix:** topological parent-first insertion (Track before TrackArtist); derive dependency assertions from DMMF; test an actual empty-database restore.
**Confidence:** static FK/order proof plus executed DMMF probe identified `TrackArtist->Track`; no live restore attempted.

### P1 — Restored 2FA accounts retain enabled flag but lose their seed
**Evidence:** `backup.ts:220-228` strips totpSecret, but not totpEnabled; `551-560` preserves enabled state; login `routes.ts:261-267` denies enabled users without a seed.
**Repro/impact:** backup/restore a password account enrolled in TOTP: correct password can never authenticate. Encrypted backup is still labeled restorable. On a fresh restore the only superadmin can be locked out.
**Fix:** sanitize restored TOTP state coherently, requiring a secure re-enrollment/recovery policy rather than retaining an impossible factor.
**Confidence:** sanitizer execution reproduced enabled=true with no seed; downstream denial statically confirmed.

### P1 — Provider sign-in bypasses the account's enabled TOTP
**Evidence:** `oauth.ts:437-437,496-500` (GitHub), `708-710,762-767` (Google), `902-904,937-938` (Telegram) directly mint sessions without reading/challenging TOTP. `acl.ts:111-115` checks enrollment, not whether this session passed a second factor.
**Repro/impact:** enroll TOTP on a provider-backed account, then log in via that provider: no local code required, including admin sessions after promotion.
**Fix:** common post-primary-auth challenge/session issuance pipeline for every provider; mark factor assurance on sessions.
**Confidence:** Telegram path reproduced with correctly signed synthetic widget fixture and a TOTP-enabled fixture user: 200/session minted; Google/GitHub static. Does not imply provider identity verification itself is broken.

### P1 — Enrollment replacement overwrites active TOTP before confirmation
**Evidence:** `account.ts:209-226` verifies step-up then overwrites the single active totpSecret while keeping totpEnabled=true.
**Repro/impact:** existing user starts replacement then closes dialog: old authenticator stops working immediately; password login now needs the unconfirmed new seed. OAuth-only users can be stranded after losing current session.
**Fix:** separate pending secret/expiry; atomically swap only after confirmation, preserving active seed until then.
**Confidence:** static, high.

### P1 — Scoped integration key can remove the owner's 2FA without step-up
**Evidence:** `account.ts:266-279` explicitly exempts API keys; `account-delete.ts:121-133` likewise permits permanent erasure with personal:write alone.
**Impact:** a stolen automation key with personal:write can disable owner 2FA (or delete account with a public confirmation phrase), contradicting the reduced-credential trust boundary. This is explicit policy, not a missing condition, but unsafe scope design.
**Fix:** interactive session plus recent factor for credential/security settings and erasure, or separately provisioned high-assurance scopes, not generic personal:write.
**Confidence:** disable route reproduced: key-only DELETE, no password/code, 200 and factor cleared. Erasure not executed.

### P1 — Production's second logger still records credential query strings
**Evidence:** `server.ts:122-128` enables Fastify default request logging in addition to custom observability; only the custom path applies redaction (`observability.ts:104-118,127`). OAuth code enters callback query at `oauth.ts:415,665`.
**Impact:** OAuth codes and any session/key query parameters enter raw request logs even while custom logs appear safe.
**Fix:** disable built-in request logs and use the redacted logger, or install a request serializer using the same redaction; verify all sinks.
**Confidence:** executed Fastify logger probe: default stream contained synthetic code/token; custom stream did not. No actual credentials printed.

### P1 — Configured bootstrap email is claimable without email ownership proof
**Evidence:** `routes.ts:178-188,193-219` accepts arbitrary supplied email and assigns superadmin whenever it equals ADMIN_BOOTSTRAP_EMAIL, not just during initial boot; no verification challenge exists in registration.
**Repro/impact:** if the configured owner address is known and unregistered, anyone registers it and receives superadmin. Setting the email alone does not securely bootstrap ownership. Not a claim about exposed dev defaults or actual deployment configuration.
**Fix:** one-time operator-issued bootstrap secret/CLI enrollment, disable privileged public registration, verified ownership.
**Confidence:** static, high; not executed against live service.

### P2 — Personal scope checks missing on several core routes
**Evidence:** `routes.ts:343-347` logout-all; `1895-1912,1917-1935` handoff read/write; `692-726` authenticated play attribution; `users.ts:212,224,239,277,311` self-private views trust id without hasPersonalAccess. Public profile playlist responses additionally leak as above.
**Impact:** even tracks:read/empty-scope keys revoke every session, read/write playback handoff, and access private self activity; read keys can poison attributed play/scrobble history.
**Fix:** central reader/writer guards, session-only session/security management; treat non-personal keys as anonymous on public routes.
**Confidence:** logout-all/handoff reproduced (200, mutation/read succeeded) with tracks:read fixture; others static.

### P2 — TOTP one-time/replay semantics incomplete
**Evidence:** login `routes.ts:266` calls verifyTotp without lastStep and never burns step. Step-up `step-up.ts:67-77` reads then unconditional update, swallowing persistence failure; confirm `account.ts:246-261` same non-atomic read/write pattern.
**Impact:** identical login OTP mints multiple sessions; concurrent step-up/confirm can reuse one OTP. Failed burn still authorizes.
**Fix:** conditional atomic lastStep update tied to secret/version; fail closed; share across every factor consumer.
**Confidence:** login replay reproduced twice with 200/session issuance; concurrency/failure modes static.

### P2 — Reset code consumption is not atomic with validity check
**Evidence:** `password-reset.ts:224-249` validates before transaction; `250-254` updates password then deletes rows without checking deletion count/version; revocations follow separately at `255-258`.
**Impact:** two parallel valid resets both succeed, including a stale request overwriting the newer chosen password; concurrent guesses pass the attempts check together. Successful password update followed by failed revocation can leave compromised credentials alive.
**Fix:** conditional token claim and password+session/key revocation in one transaction; account-scoped serialization and atomic attempt budget.
**Confidence:** static, high; no real reset performed.

### P2 — Quarantine “restore” loses relationships permanently
**Evidence:** `admin.ts:1009,1032,1041` and `bulk.ts:461-479` snapshot only Track then delete; restore `admin.ts:1091` recreates only Track. Track deletion cascades TrackArtist (`schema.prisma:125-129`) and other track-owned relations.
**Impact:** undo does not restore credits, playlist membership, likes/listening history; metadata fields not allowlisted in `admin.ts:110-139` also disappear. A restorable quarantine is not an actual undo.
**Fix:** soft deletion or relational snapshot/transactional restoration; explicitly disclose irrecoverable effects.
**Confidence:** static, high.

## SUGGESTIONS (new gaps, not existing mechanisms)

- **P1:** DB-free adversarial HTTP auth matrix across every session/API-key scope, plus concurrent token-consumption tests. Current pure tests miss the route wiring gaps; `admin-route-guard.test.ts:49-58,85-88` only scans text and never verifies the requested action is write.
- **P1:** Browser-bound, single-use OAuth state with PKCE and short-lived client exchange code instead of 30-day bearer tokens in redirect URLs (`oauth.ts:96-139,380-382,397,416`). HMAC authenticity/expiry already exists; browser binding/PKCE does not.
- **P2:** Export continuation/truncation metadata: “full” account export silently caps collections (`account.ts:30-36,297-352`) and offers no way to retrieve omitted personal records.
- **P2:** Snapshot-consistent backup capture and automated full restore drills. Existing paging/encryption/retention are implemented; reads at `backup.ts:309-323` do not share a DB snapshot.

## Verification and limits

Executed only scratch `api-security-probes.mts` with synthetic fixtures/monkeypatched Prisma and Fastify inject, plus dependency-order introspection; exit 0. It does not prove live deployment exploitation or DB concurrency reproduction. No root tests/build or DB integration runs. Existing parent gate results are separate. No source modified. Probe file retained beside this report.

## Coverage ledger

Fully read current working contents in bounded batches (inclusive ranges below). This is this partition, not the entire monorepo. Initial oversized output truncated part of server/config, then both were explicitly reread completely. No assigned source/test file remains partially read.

- `apps/api/src/account-delete.test.ts`: 1–83 (full).
- `apps/api/src/account-delete.ts`: 1–163 (full).
- `apps/api/src/account.test.ts`: 1–123 (full).
- `apps/api/src/account.ts`: 1–386 (full).
- `apps/api/src/acl.test.ts`: 1–113 (full).
- `apps/api/src/acl.ts`: 1–156 (full).
- `apps/api/src/admin-ops.test.ts`: 1–24 (full).
- `apps/api/src/admin-ops.ts`: 1–342 (full).
- `apps/api/src/admin-route-guard.test.ts`: 1–92 (full).
- `apps/api/src/admin.ts`: 1–1350 (full).
- `apps/api/src/api-keys.ts`: 1–101 (full).
- `apps/api/src/app-release.ts`: 1–67 (full).
- `apps/api/src/approval-gate.test.ts`: 1–100 (full).
- `apps/api/src/approval-gate.ts`: 1–174 (full).
- `apps/api/src/approvals.test.ts`: 1–77 (full).
- `apps/api/src/approvals.ts`: 1–168 (full).
- `apps/api/src/audit.test.ts`: 1–11 (full).
- `apps/api/src/audit.ts`: 1–234 (full).
- `apps/api/src/auth.test.ts`: 1–22 (full).
- `apps/api/src/auth.ts`: 1–140 (full).
- `apps/api/src/backup.integration.test.ts`: 1–148 (full).
- `apps/api/src/backup.test.ts`: 1–204 (full).
- `apps/api/src/backup.ts`: 1–627 (full).
- `apps/api/src/branding.test.ts`: 1–50 (full).
- `apps/api/src/bulk.test.ts`: 1–234 (full).
- `apps/api/src/bulk.ts`: 1–536 (full).
- `apps/api/src/config.ts`: 1–539 (full).
- `apps/api/src/credits.test.ts`: 1–38 (full).
- `apps/api/src/credits.ts`: 1–60 (full).
- `apps/api/src/db.ts`: 1–33 (full).
- `apps/api/src/downloads.ts`: 1–155 (full).
- `apps/api/src/enrichment-routes.ts`: 1–47 (full).
- `apps/api/src/http.test.ts`: 1–525 (full).
- `apps/api/src/lib.test.ts`: 1–109 (full).
- `apps/api/src/lib.ts`: 1–231 (full).
- `apps/api/src/lib/config-cache.ts`: 1–33 (full).
- `apps/api/src/lib/origin.test.ts`: 1–60 (full).
- `apps/api/src/lib/origin.ts`: 1–73 (full).
- `apps/api/src/lib/safe-fetch.test.ts`: 1–103 (full).
- `apps/api/src/lib/safe-fetch.ts`: 1–179 (full).
- `apps/api/src/lib/secrets.test.ts`: 1–106 (full).
- `apps/api/src/lib/secrets.ts`: 1–116 (full).
- `apps/api/src/lib/url-guard.test.ts`: 1–49 (full).
- `apps/api/src/lib/url-guard.ts`: 1–186 (full).
- `apps/api/src/maintenance.test.ts`: 1–28 (full).
- `apps/api/src/maintenance.ts`: 1–141 (full).
- `apps/api/src/metrics-detail.test.ts`: 1–347 (full).
- `apps/api/src/metrics-detail.ts`: 1–310 (full).
- `apps/api/src/monitor.ts`: 1–163 (full).
- `apps/api/src/oauth.test.ts`: 1–265 (full).
- `apps/api/src/oauth.ts`: 1–940 (full).
- `apps/api/src/observability.test.ts`: 1–225 (full).
- `apps/api/src/observability.ts`: 1–243 (full).
- `apps/api/src/password-reset.test.ts`: 1–318 (full).
- `apps/api/src/password-reset.ts`: 1–283 (full).
- `apps/api/src/retention.test.ts`: 1–224 (full).
- `apps/api/src/retention.ts`: 1–187 (full).
- `apps/api/src/route-contract.test.ts`: 1–77 (full).
- `apps/api/src/routes.ts`: 1–1989 (full).
- `apps/api/src/secrets-at-rest.test.ts`: 1–298 (full).
- `apps/api/src/server.ts`: 1–460 (full).
- `apps/api/src/step-up.test.ts`: 1–50 (full).
- `apps/api/src/step-up.ts`: 1–78 (full).
- `apps/api/src/totp.test.ts`: 1–167 (full).
- `apps/api/src/totp.ts`: 1–219 (full).
- `apps/api/src/user-admin.test.ts`: 1–60 (full).
- `apps/api/src/user-admin.ts`: 1–33 (full).
- `apps/api/src/users.ts`: 1–476 (full).
- `apps/api/src/webhooks.test.ts`: 1–145 (full).
- `apps/api/src/webhooks.ts`: 1–419 (full).

Additional files actually read:
- `apps/api/package.json`: full (one line).
- `apps/api/prisma/schema.prisma`: **partial, lines 1–160 only** (User, Session, Artist, TrackArtist and start of Track); remainder unreviewed by this partition. DMMF models/relations additionally inspected programmatically, not source-read coverage.
- Scratch `api-security-probes.mts`: authored and executed, not repository source.

Not read: blocked root `AGENTS.md`; secrets/.env/مخزن رمز محرمانهٔ بیرون از مخزن (intentionally); all other repository source outside this partition, including imported media/feature implementations, frontend/native/infra/docs and migrations. Importing modules for probes is not claimed as reading them. Coverage identifiers/ranges programmatically aggregated from read calls.


---

## api-features-review

# API feature audit — 2026-12-18

Scope: `/media/ahmad/Data/mymusic/apps/api/src` feature/media modules, current working tree. Read-only review; only this report was written. No credentials, blocked AGENTS, installs, database connections, production requests, root tests/builds, commits or staging. Parent owns deployment/runtime/gate evidence and adjacent security/infra/shared-package review.

## BUGS / ISSUES

No P0 established. Paths below are relative to `apps/api/src`. **Static** means source-confirmed but not exercised end-to-end. **Reproduced** means an isolated actual-code probe, with a dummy localhost-port-1 database URL and no database access.

### P1

1. **HLS/native ffmpeg bypasses guarded egress. Static.** `discover.ts:2436–2439` detects an HLS response and calls `streamAudioViaFfmpeg`; `2225–2230` passes the remote URL as both cache key and ffmpeg input to `audio-cache.ts:125`. Its documented local-input requirement (`107–109`) is not enforced. The fallback at `discover.ts:2235–2240` checks only the initial URL, then also hands it to ffmpeg. Trigger: a discovered/fallback public media endpoint serves an HLS manifest containing an internal segment/key URL, or redirects/rebinds when ffmpeg reopens it. Native ffmpeg, not safeFetch, follows those secondary requests. Impact: server-side internal-network requests despite the JS guard. Fix: sandbox native network egress and fetch/validate every manifest/key/segment through pinned guarded transport; never hand an untrusted remote playlist directly to ffmpeg. No hostile network exploit was run; parent's successful JS URL-guard tests do not cover this separate sink.

2. **Switching rooms leaves the old subscription authorized indefinitely. Static.** `rooms.ts:191–209,227–249` moves membership but does not detach/close existing sockets. `rooms-ws.ts:320–322,356–363` broadcasts to the old channel without checking membership; the socket switches only on its *next inbound message* (`500–514`). Trigger: join/create room B over REST while keeping a silent WebSocket to populated room A. Impact: departed listener continues receiving A's chat, member list and track URLs. Fix: immediately revoke/rebind all old-room sockets on every membership transition, cross-replica, and validate subscription authorization before delivery. Existing leave/kick cleanup does not cover join/create.

3. **Socket authorization survives session revocation/expiry. Static.** `rooms-ws.ts:459–466` authenticates once and retains `user`; subsequent actions (`500–523`) only reload room membership and check the cached principal. Trigger: logout/revoke the session or let it expire while leaving membership/socket intact. Impact: old connection can continue reading and writing room state until transport closure. Fix: retain session identity/expiry and revalidate periodically or per mutation, plus revocation fan-out. Adjacent auth lookup (`auth.ts:77–82`) rejects revoked/expired sessions on fresh requests, so this is specifically a WS lifecycle gap.

4. **Cover storage can delete live assets and the repair path excludes them. Static; production symptoms independently reported by parent.** `covers.ts:254–275` removes oldest files without consulting any DB references. Mirroring stores the local URL as the durable value, but `193` accepts a local URL without checking disk; `catalogue-health.ts:89–94` only repairs null/icon covers, excluding missing local files. Trigger: budget eviction or missing volume/file, then read/re-enrich that row. Impact: permanent cover404 until special repair; the proxy memo (`covers.ts:307–329`) also retains dead entries. Fix: reference-aware GC, preserve origin/provenance, inventory referenced-but-missing assets, and let repair re-fetch them. Parent reports `prod-cover-integrity.json`/`public-browser.json`; I did not independently reproduce their production totals or attribute all existing loss to pruning.

### P2

5. **Room votes replace the currently playing item, not just pending priority. Reproduced comparator; advance effect static.** `rooms-ws.ts:273–275,291,405–414` sorts *all* unplayed entries by votes. Probe: A had `startedAt` and position0; B had null start/position1; voting B made B the head immediately. Next marks B played, then starts A again. Impact: mid-song switch to an unstarted item, discarded upvoted track, previous song restart. Fix: pin the active `startedAt` item separately and vote-sort only upcoming items. `room-presence.test.ts:78–99` currently enshrines vote-first ordering but has no active-track case.

6. **Room votes/seeks are not replicated. Static.** Votes are process-local maps (`rooms-ws.ts:41–42,57–74`); bus publishes only `{kind:'room'}` and each replica independently rebuilds priority (`278–291`). `room-bus.ts:38–43` has no vote/seek event. Host seek (`rooms-ws.ts:345–352,587`) also stays local. Trigger: room participants/REST next requests land on different replicas. Impact: conflicting queue heads, lost votes and unsynchronized seeking. Fix: transactional shared vote/active-playback state and bus delivery of seek/revision updates. Existing cross-replica chat/mute bus is not sufficient.

7. **Telegram post identities collide within a channel. Reproduced.** `telegram-crawler.ts:260` takes only the first12 base64url characters of `channel/post`; these encode the channel prefix, often none of the post number. Actual parser probe with RadioJavan/101 and /102 yielded identical `tg-UmFkaW9KYXZh`. Import uses this stable provider id through `discover.ts:2020–2023`; later tracks are skipped as existing. Fix: full safe encoding or hash of the entire post reference; regression-test distinct posts from a long channel name.

8. **New path-form resolvers cannot be looked up by health patrol. Reproduced.** `lib/resolution-key.ts:13–19` only parses `?id`/`?q`; current writers use `/yt-stream/:id` and `/yt-search/:q` (`discover.ts:120–121,1264`). Probe returned null for both current shapes. `stream-patrol.ts:54–60,103–124,215–217` therefore misses their persisted resolution, keeps reporting unchecked and re-warms unnecessarily. `stream.ts:487–502` resolver branch also returns before the measurement write at549. Impact: played resolver rows can remain unverified/excluded from measured-only radio/AI indefinitely. Fix: parse current and legacy routes centrally and record verified serving in the common resolver path. Existing resolution-key tests only cover legacy query forms.

9. **RSS import has no route to becoming playable. Static API contract.** `podcasts.ts:547–559` imports episode URLs but never probes/stamps `streamCheckedAt`; episode creation does not either (`459–466`). `/play` and `/stream` reject unstamped raw episodes (`podcast-playback.ts:201–205,233–235`). No API feature writer of `streamCheckedAt` was found. Also catalogue `playable` ignores attached tracks (`podcasts.ts:416–417`) although `/play` supports them (`226–231`). Impact: ordinary RSS-imported episodes remain409, or an attached playable episode is advertised disabled. Fix: bounded probe job during/after import, reset verification when URL changes, and derive listing/playability from the same attached-track-or-verified-stream predicate. External scripts were not reviewed; no claim that legacy/operator imports can never stamp it.

10. **Archive relevance pagination repeats/skips songs. Static.** `archive.ts:97–100,125–127` applies DB offset to a large newest-first candidate window, reranks that window, then takes only page size. Trigger: a highly relevant older song lies in overlapping windows for offset0 and offset30. It can head both pages; other candidates never surface. Fix: rank/order before pagination in SQL, or stable ranked cursor/materialized result ids. Facet aggregates (`102–120`) also omit the hidden-row filter used by results, producing counts/options for inaccessible tracks.

11. **Telegram linking commands are parsed but never executed by webhook. Static.** `telegram.ts:181` accepts link/linktoken/unlink/queue/now; webhook `581–609` handles only start/search. Trigger: send `/linktoken` as the REST UI explicitly instructs (`465–470`). Impact: no reply/token; fresh chat linking cannot complete through this bot. Fix: wire the already-existing command helpers with chat ownership checks, or remove unsupported advertised contracts. Helpers/unit tests existing is not a working webhook integration.

12. **Monthly recap delivery freezes an incomplete current month and drops partial failures. Static.** Scheduler calls `pushMonthlyRecaps` every tick (`scheduler.ts:159`); `recap-push.ts:54–58,196–222` selects the *current* month and marks the whole month delivered after any one successful send. Trigger: first play/link early in month, or one of several chats transiently fails. Impact: an early partial recap becomes final; later listeners and failed recipients never receive that month. Fix: deliver the completed previous month on a deliberate schedule, track per-recipient delivery/retry, and heartbeat long claims. Configuration inconsistency: `193` only reads env token while normal bot delivery uses DB-backed `resolveBotToken` (`telegram.ts:65–75`).

13. **Provider timeout releases resolver capacity while yt-dlp is still alive. Static.** `discover.ts:1677–1684` holds a global slot around `providerTimeout(searchYtdlp(...),7000,[])`; timeout helper (`299–305`) does not cancel its input. Slot releases at2202 after7s, but subprocess timeout is40s (`ytdlp-worker.ts:242`). Trigger: repeated slow preview searches. Impact: advertised six-process ceiling does not bound actual concurrent children/CPU. Fix: abort/kill the child before releasing its slot, or keep slot ownership until underlying task settles while returning a separate response deadline.

## SUGGESTIONS (verified gaps, not implementation)

- **P1 test priority:** active-track voting, silent room switching, revoked-session WS, and cross-replica votes/seeks need transport-level regression tests; helper-only priority tests miss these lifecycle contracts.
- **P2 catalogue repair:** extend current null/icon cover backfill into reference/file-integrity reconciliation with provenance, retry state and operator preview. This complements, not replaces, existing cover mirroring/backfill.
- **P2 honest portability:** `library-export.ts:111–144` silently caps history/likes/items and exports only profile headers, not profile likes/history. Add truncation metadata and a paged/streaming complete export; do not present the bounded snapshot as everything owned.

## Verification and coverage ledger

Executed one isolated actual-code Node/tsx probe: current resolver keys → null; two distinct Telegram posts → same id; voting pending B → B ahead of started A. No test suite was executed here. Parent owns test/build/runtime results. Native HLS exploitation, DB races and live WS scenarios remain static findings.

**Fully read production files:** ai-engine.ts; analytics.ts; archive.ts; artist-refresh.ts; audio-cache.ts; auto-ingest.ts; catalog-live.ts; catalogue-health.ts; charts.ts; comments.ts; covers.ts; duplicates.ts; fingerprint.ts; genre-refresh.ts; jobs.ts; karaoke.ts; library-export.ts; live-radio.ts; lyrics-backfill.ts; lyrics-lrclib.ts; metadata-enrichment.ts; playlist-access.ts; playlist-rules.ts; playlists-auto.ts; playlists-blend.ts; podcast-offline.ts; podcast-playback.ts; podcasts.ts; profiles.ts; radio.ts; reactions.ts; recap-push.ts; recap-routes.ts; recommendations.ts; retry.ts; room-bus.ts; rooms.ts; rooms-ws.ts; scheduler.ts; search-insights.ts; search-suggest.ts; social.ts; source-health.ts; spotify-crawler.ts; stream-patrol.ts; stream.ts; telegram-crawler.ts; telegram-recap.ts; warm-queue.ts; ytdlp-worker.ts; sourcer/fetch-html.ts; sourcer/index.ts; lib/artist-match.ts; lib/config-cache.ts; lib/loudness-scan.ts; lib/loudness.ts; lib/media-file.ts; lib/media-input.ts; lib/media-routing.ts; lib/resolution-key.ts; lib/track-identity.ts; lib/waveform.ts.

**Sampled production:** discover.ts (all except681–769); telegram.ts (1–395 and457–613; middle output truncated); lastfm.ts (1–252 and approximately264–362; middle output truncated). **Unread in assigned production scope:** genres.ts; lib/search-core.ts.

**Fully read tests:** audio-cache.test.ts; catalog-live.test.ts; comments-routes.test.ts; podcasts.test.ts; recap-push.test.ts; room-presence.test.ts; rooms-host.test.ts; stream-cache.test.ts. lib/resolution-key.test.ts was sampled through search results. Other associated tests were inventoried only, not fully reviewed. The initial filtered inventory contained124 TypeScript files; this is not a claim of exhaustive test coverage. Adjacent auth/db/lib imports were sampled only to trace contracts. All security-owner modules and prisma/scripts/shared packages remain outside this partition; blocked AGENTS and credential files were not read.


---

## web-review

# Public web / playback / PWA audit — Kanzhe

## Scope, method, and confidence

Read-only review of the working copy in `/media/ahmad/Data/mymusic`, restricted to `apps/web` excluding `app/admin`. No repository edits, staging, commits, installs, builds, tests, servers, credential files, or `.env` reads were performed by this reviewer. The only deliverable written is this scratch report. Initial `git status --short` confirmed modified admin/mobile/shared files and an untracked mobile icon; public-web files examined here were the working-copy versions. Admin and shared-package implementation audits belong to other reviewers. API route fragments were consulted only to verify the track-ID/slug and logout contracts.

Evidence below is **direct source confirmation**, not a claim of browser reproduction. Parent separately reported: live development-stack login-opening failure twice, delayed smoke login passing, auth-2fa spec passing, production smoke passing with three auth checks skipped because QA_TOKEN was unavailable, no overflow on sampled public desktop/mobile routes, and genuine cover 404s. Those are parent observations, not tests run here. The suspected early-login race is explicitly qualified below. Production build/gates and visual/accessibility/device validation remain with the parent.

No P0 demonstrated. Severity: P1 = significant session/privacy/playback/offline breakage; P2 = narrower correctness, recovery, or accessibility defect. Estimates are engineering time before cross-browser QA, not commitments.

## BUGS / ISSUES

### P1-W01 — Header logout drops the token before requesting server revocation
- **Evidence:** `apps/web/app/components/SiteHeader.tsx:248-256`; token acquisition `apps/web/app/api.ts:10-14`; server contract `apps/api/src/routes.ts:274-279`.
- **Trigger:** use the persistent header's Logout (not the distinct home-view logout implementation).
- **Impact:** localStorage is cleared before `api.post('/auth/logout')`, so its token reader supplies no bearer and the server returns 401. The UI navigates away as if logout succeeded while that session remains usable until expiry. Immediate navigation additionally makes the fire-and-forget request unreliable.
- **Fix:** capture/send the existing bearer, await revocation (with an explicit failure policy), then clear local state and notify other surfaces. Home's implementation already orders token removal later (`home-view.tsx:608-615`) but does not await revocation either. **Effort:** 1–3h.

### P1-W02 — Gapless decoding sends the account bearer to external stream hosts
- **Evidence:** `apps/web/app/player.tsx:858-867`; `apps/web/app/media-routing.ts:91-105`; `apps/web/app/api.ts:37-40`.
- **Trigger:** enable gapless; direct media routing or a dedicated external stream CDN supplies the upcoming decoded audio URL.
- **Impact:** `fetch(url, { headers: authHeaders() })` attaches the app's session bearer to that URL, even when it is not the API origin. A destination that accepts the CORS preflight receives the bearer. If it rejects Authorization, decoding instead fails and falls back. Plain `<audio>` does not need that header.
- **Fix:** attach auth only after comparing the resolved destination origin to the API's trusted origin; do not trust arbitrary catalogue/CDN URLs with the session token. **Effort:** 2–4h plus routing tests.

### P1-W03 — Cancelling/navigating during microphone permission does not cancel capture
- **Evidence:** `apps/web/app/karaoke/recorder.ts:108-151,195-215`; `apps/web/app/karaoke/page.tsx:185-189,234-247,258-280`.
- **Trigger:** start a take, then change selected track or leave the page before `getUserMedia()` resolves; subsequently grant permission.
- **Impact:** cleanup/cancel runs before the stream exists. The pending `start()` then stores the newly granted stream and starts MediaRecorder after cleanup, leaving microphone capture running without the active recording page (or attributing it to a newly selected track).
- **Fix:** generation/disposed guard around permission resolution; stop every track on stale resolution; gate `startTake`'s post-await updates on the same operation/selection generation. **Effort:** 3–6h.

### P1-W04 — An armed gapless successor survives Pause and manual track changes
- **Evidence:** `apps/web/app/player.tsx:942-969,983-999,1247-1259`; next/prev `577-587`; manual play `1718-1735`.
- **Trigger:** with gapless on, wait until a successor buffer is scheduled, then pause, choose another track, or press Next before its start time.
- **Impact:** scheduled AudioBufferSource is not cancelled by these paths. It can start audibly while transport is paused, or the old armed track can become audible over a new selection. The armed branch also advances the engine without first validating that it still represents its expected predecessor/successor.
- **Fix:** invalidate/cancel armed voices on pause, selection, queue reorder/removal, and ownership transitions; validate generation and expected queue item before promotion. **Effort:** 1–2d with scheduling tests.

### P1-W05 — Offline success state is a request, not evidence of a downloaded file
- **Evidence:** `apps/web/app/home-view.tsx:547-556`; `apps/web/app/podcasts/offline/page.tsx:123-144,200-220`; worker `apps/web/public/sw.js:108-132`.
- **Trigger:** pin with no controlling worker, failed fetch, unavailable storage/quota, or worker eviction after its media ceiling.
- **Impact:** home immediately announces pinnedOffline and persists the row; podcast page marks Saved and disables retry. Worker swallows download errors and sends no completion/error acknowledgement. Metadata survives failed downloads and eviction, so users discover missing audio only after going offline.
- **Fix:** message IDs + worker acknowledgements, downloading/failed/ready states, cache reconciliation, and removal/eviction notifications. Never mark complete from postMessage alone. **Effort:** 1–2d.

### P1-W06 — Offline music is not reachable after a normal cold/offline start
- **Evidence:** worker `apps/web/public/sw.js:26,209-234,238-243`; pins UI `apps/web/app/home-view.tsx:1520-1531`, `apps/web/app/profile/page.tsx:790-816`, `apps/web/app/podcasts/offline/page.tsx:170-184`.
- **Trigger:** download music successfully, close the app, return offline after the API snapshot TTL, or with an account bearer.
- **Impact:** authenticated catalogue requests bypass offline cache; anonymous snapshots expire after five minutes. All three saved-pin lists render titles/removal or static text, **no Play control**. Persisted pins lack complete artist/duration playback metadata, and the player does not restore a local queue on boot. Downloaded bytes can therefore remain on disk with no usable playback entry point.
- **Fix:** durable local offline-library records independent of account-only catalogue reads, real playable rows backed by cache availability, and an offline route/shell for cold starts. **Effort:** 2–4d.

### P1-W07 — Download URLs and playback cache keys disagree
- **Evidence:** `apps/web/app/album/page.tsx:72-76`; home pin resolver `apps/web/app/home-view.tsx:537-549`; adaptive source selection `apps/web/app/player.tsx:655-668`; worker interception `apps/web/public/sw.js:256-279`.
- **Trigger:** pin an album with CDN/direct routing, play a pinned track whose adaptive quality chooses `?variant=...`, or use direct media URLs outside `/api/v1/media/` and `/api/v1/stream/`.
- **Impact:** album always pins API proxy URLs and never writes `jm_pins`; player may request a CDN/direct URL or quality variant. Exact cache matching misses differing URLs. Worse, direct arbitrary audio URLs may be cached by `pin()` but the fetch handler never routes those paths through `fromPinnedAudio`, so their cached copy is unused.
- **Fix:** unify pin/playback source/quality selection, persist album pins, and handle explicitly registered pinned URLs before pathname-specific routing. Preserve known playable copies during routing migration (home currently unpins old URLs before new downloads complete at `289-304`). **Effort:** 1–2d.

### P2-W08 — Late-opening tabs never request a full owner snapshot
- **Evidence:** `apps/web/app/player.tsx:1952-1955,1987-2000`; `apps/web/app/playback-owner.ts:224-232`.
- **Trigger:** tab A is already playing with a stable queue; open tab B after the last structural change.
- **Impact:** owner emits only position every second; full queue/transport snapshots are sent only on React transport changes. A new follower cannot reconstruct the current track from position frames and stays empty until the owner changes state.
- **Fix:** hello/request-snapshot handshake on channel subscription, or periodic bounded full snapshots. **Effort:** 3–5h.

### P2-W09 — Reacquiring ownership can leave a deck unloaded but labelled loaded
- **Evidence:** `apps/web/app/player.tsx:1929-1945` versus source early-return `1144-1147`.
- **Trigger:** a tab loses ownership, retains its queue, then becomes owner again without changing the selected track/source.
- **Impact:** onLost removes `src` but not `data-jm-track`. On reacquisition the loader sees the matching dataset key and returns without assigning `src`; playback may stay silent.
- **Fix:** park decks through the common `parkDeck()` helper (clears the dataset) and explicitly carry the received playhead into the newly loaded deck. **Effort:** 2–4h.

### P2-W10 — Remote Stop and keyboard transport bypass the owner bridge
- **Evidence:** `apps/web/app/player.tsx:2054` versus bridged pause/next at `2045-2061`; global keyboard `2218-2232`; `playback-owner.ts:37` already defines a stop command.
- **Trigger:** use Close Player/Stop or Space/Shift+N/P in a follower tab while another tab owns the sound.
- **Impact:** raw local `stop`, `engine.pause/play`, and local next/prev only mutate the inaudible follower. Sound continues from the owner despite the apparent action; a later snapshot can undo local UI state.
- **Fix:** route every user/native/media-session action through one owner-aware command API, including stop and keyboard handlers. **Effort:** 0.5–1d.

### P2-W11 — Gapless progress/scheduling ignores playback-rate changes
- **Evidence:** `apps/web/app/player.tsx:907,915-918,961-965,1309-1321`.
- **Trigger:** gapless buffer source is active while podcast speed or karaoke pitch changes effective playback rate.
- **Impact:** `gaplessPosition` advances one media second per context second regardless of source.playbackRate; handover schedules remaining media seconds as wall-clock seconds. Clocks/seeks and successor start drift or overlap at non-1x rates.
- **Fix:** accumulate media time at rate-change boundaries and convert remaining media duration to audio-clock delay; reschedule armed successors when rate changes. **Effort:** 1–2d.

### P2-W12 — Home search responses race and results beyond the preview disappear
- **Evidence:** `apps/web/app/home-view.tsx:216-236,1545-1561,1636,1689-1692`.
- **Trigger:** submit query A, then B/clear before A returns; or search has more than 24 matches.
- **Impact:** uncancelled A can overwrite B's results and loading/error state. Only first 24 matches render; See Archive links to `/archive` without carrying the query, losing the remaining search results context.
- **Fix:** sequence/AbortController for full-list loads and a query-preserving archive link using its `search` parameter. Suggestions already have cancellation; reuse that model. **Effort:** 3–6h.

### P2-W13 — New-tracks refresh button does not refresh client data
- **Evidence:** `apps/web/app/live-updates.tsx:54-60`; home data boot `apps/web/app/home-view.tsx:244-279`; read hook `apps/web/app/use-resource.ts:71-96`.
- **Trigger:** receive a tracks SSE event, click the pill while staying on a mounted public page.
- **Impact:** `router.refresh()` refreshes the server component payload, preserving client state. Home's mount-only API fetches and useResource's unchanged key/nonce do not rerun; pill count is nevertheless cleared, falsely implying catalogue updates were applied.
- **Fix:** shared catalogue invalidation/revalidation signal consumed by read hooks and mount-only loaders, or targeted refresh callbacks. **Effort:** 0.5–1d.

### P2-W14 — Sleep timer disappears on navigation although playback persists
- **Evidence:** `apps/web/app/home-view.tsx:492-496`; `apps/web/app/player-hooks.ts:44-62`; persistent provider `apps/web/app/layout.tsx:152-166`.
- **Trigger:** set a sleep timer at home, then navigate to another listening page.
- **Impact:** home unmounts and hook cleanup cancels the timeout while global audio continues, with no indication that the timer was cancelled.
- **Fix:** own timer/deadline in PlayerProvider or an app-global store, not a route. **Effort:** 3–6h.

### P2-W15 — Podcast detail speed buttons do not control the player
- **Evidence:** `apps/web/app/podcasts/[id]/page.tsx:69-71,83-96,149-154`; contrast catalogue's working `apps/web/app/podcasts/page.tsx:99-106`.
- **Trigger:** open a show's canonical detail URL, choose 1.5x/2x, play an episode.
- **Impact:** selection only changes request query/local state; returned `playbackRate` is discarded and `setRate` is never called. UI promises a rate that the actual audio does not adopt.
- **Fix:** bind these controls and play result to the shared player's rate with an explicit lifecycle policy. **Effort:** 1–3h.

### P2-W16 — Persistent dock hides stream errors outside home
- **Evidence:** `apps/web/app/player-dock.tsx:41-57,368`; errors are set at `apps/web/app/player.tsx:1285-1288,1428-1429`; home alone displays them at `apps/web/app/home-view.tsx:1032-1033`.
- **Trigger:** broken stream from album/artist/profile/track page.
- **Impact:** engine pauses with an error but dock reads/displays notice only, not error. User sees playback stop without the failure reason or a recovery action.
- **Fix:** shared accessible status/error region in persistent shell/dock, with retry action and distinct preparing state. **Effort:** 2–4h.

### P2-W17 — Slug track pages lose their server share metadata
- **Evidence:** `apps/web/app/sitemap.ts:67-70`; client slug resolution `apps/web/app/track/[id]/page.tsx:69-72`; server `apps/web/app/track/[id]/track-data.ts:26-35`; API `apps/api/src/routes.ts:521-536`.
- **Trigger:** share/search-crawl the slug URLs emitted by sitemap.
- **Impact:** client correctly calls `/tracks/by-slug/:slug`, but metadata loader always calls `/tracks/:id`, which queries ID. Valid slug pages produce Track not found/generic metadata and fallback OG content.
- **Fix:** share the UUID/slug resolution policy between server and client; retain hidden-row filtering. **Effort:** 2–4h.

### P2-W18 — Room chat discards unsent drafts and Leave fabricates success
- **Evidence:** `apps/web/app/room/page.tsx:292-324,486-493`.
- **Trigger:** send chat on failed REST transport, or press Leave while network/server rejects the request.
- **Impact:** draft clears before success and is not restored; leave helper returns an empty/body object on error but caller unconditionally stops playback and sets inRoom:false. Next poll can put the listener back in the room; draft text is lost.
- **Fix:** return a typed success result from room mutation helper, clear drafts only after acknowledgement (or restore on failure), and leave room state unchanged on rejected departure. **Effort:** 3–6h.

### P2-W19 — Moderator “undo delete” republishes someone else's comment under moderator identity
- **Evidence:** `apps/web/app/track/[id]/comments.tsx:228-257,260-261`.
- **Trigger:** moderator deletes another user's comment, then chooses Undo.
- **Impact:** undo calls ordinary authenticated comment creation using the moderator's session; original authorship/creation time is not restored. The UI labels this undo rather than a new post by the moderator.
- **Fix:** server soft-delete/restore with authorization, or restrict recreation undo to own comments and label the identity/time change explicitly. **Effort:** 0.5–1d (server restore longer).

### P2-W20 — Step-up strips significant whitespace from valid passwords
- **Evidence:** `apps/web/app/profile/security/page.tsx:53-58`.
- **Trigger:** user's valid password starts/ends in whitespace; use it to disable 2FA or erase account.
- **Impact:** helper sends `.trim()`ed password rather than the entered credential, so validation fails. Input-emptiness checking should not normalize the secret itself.
- **Fix:** preserve original password bytes; normalize only a separately identified TOTP value. **Effort:** 1–2h.

### P2-W21 — Two mounted theme pickers can overwrite each other's palette
- **Evidence:** sidebar picker `apps/web/app/home-view.tsx:713-715`; header account picker `apps/web/app/components/SiteHeader.tsx:379-401`; `apps/web/app/components/WebThemePicker.tsx:87-111`.
- **Trigger:** open header account menu (mounts picker), choose a palette there, then change mode using the already-mounted sidebar picker (or the reverse).
- **Impact:** palette state is private to each instance, updated only at mount; mode events synchronize mode only, palette changes dispatch no event. Changing mode calls applyWebTheme(next, stalePalette), reverting the other picker's selected palette.
- **Fix:** canonical palette store/event and subscriptions for every picker, same as mode. **Effort:** 2–4h.

### P2-W22 — Accessibility: global arrows interfere with menus; overlapping modal traps compete
- **Evidence:** `apps/web/app/player.tsx:2202-2205,2208-2226`; dialog handling `apps/web/app/use-dialog.ts:45-72`; home can open Lyrics while fullscreen stays open at `apps/web/app/home-view.tsx:1210-1215,1230-1245`.
- **Trigger:** press arrows on non-input interactive controls/menus while a track is loaded; or open a second modal without closing the first.
- **Impact:** only Space checks interactive/modal context; ArrowLeft/Right prevent default and seek even in other keyboard widgets. Every open useDialog installs an independent capture handler; no topmost-modal arbitration exists, so multiple traps can move focus/close simultaneously.
- **Fix:** ignore transport shortcuts inside active widgets/modals unless explicitly scoped; use a modal stack and make inactive content inert. **Effort:** 1–2d + keyboard/screen-reader QA.

### P2-W23 — Range responses can advertise bytes that do not exist
- **Evidence:** `apps/web/public/sw.js:155-165,194-200`.
- **Trigger:** seek request `bytes=0-999` for a cached entity smaller than that explicit end, or a cached cross-origin response whose Content-Length is unavailable.
- **Impact:** end is not clamped to size-1; generated Content-Range/Content-Length exceed actual returned bytes. Unknown-size open ranges generate `bytes start-*/*`, not a valid byte-range response range. Strict media clients may reject/truncate playback.
- **Fix:** clamp explicit ends, determine actual size or return full 200 for unknown-length cases, and verify range semantics with suffix/open/overshoot cases. **Effort:** 3–6h.

### Qualified P2-W24 — Early header Login can be lost before home subscribes
- **Evidence:** `apps/web/app/components/SiteHeader.tsx:352-366`; delayed home mount `apps/web/app/page.tsx:18-23,42`; listener/flag consumption `apps/web/app/home-view.tsx:621-633`.
- **Trigger:** click already-interactive header Login on `/` before PlayerPage's effect has installed `jm-auth-open` listener.
- **Impact:** same-route branch only dispatches a transient event, with no stored intent. Event disappears and modal never opens until clicked again. Parent reports two live dev failures versus delayed-smoke success, consistent with this race; **the causal timing was not independently instrumented here**, so do not call it a fully reproduced production bug.
- **Fix:** set the pending auth flag on every login request (including `/`), consume via shared mounted auth provider/state, and test click immediately after header hydration. **Effort:** 2–4h.

## Product shortcomings / SUGGESTIONS (not security defects)

1. **P2, offline-library usability:** implement playable saved-download rows and state reconciliation as W05–W07, not a second download feature. Album pinning, home pins, podcast manifest download and profile removal already exist. Add storage usage, progress, retry, and explicit quota/eviction UX after correctness. **2–4d**.
2. **P2, station continuity:** `/radio` reads `elapsedSeconds` (`app/radio/page.tsx:40`) but its play handler `126-130` never seeks, and both station UI surfaces load only once (`components/LiveRadioStrip.tsx:24-28`). They function as queue snapshots, not a synchronized live station. Either label honestly or add server-time tune-in/revalidation and continuation policy. **1–3d**, feature semantics to confirm.
3. **P2, room discovery:** room add UI only renders `catalog.slice(0,20)` (`app/room/page.tsx:592-605`) without search/paging. Add existing public search integration rather than inventing another catalogue backend. **0.5–1d**.
4. **P2, browse completeness/mobile action parity:** albums cap at 48 with no paging (`app/albums/page.tsx:32-34,76-115`); archive and album row Play/Queue are desktop-only (`app/archive/page.tsx:227-243`, `app/album/page.tsx:211-227`) with static titles on mobile. Search exists and mobile detail-then-play works, so these are extra taps/discoverability gaps, not wholly unplayable content. **1–2d**.
5. **P2, save mix reliability/order:** AI mix save creates a playlist then adds tracks in concurrent batches (`components/AiMixStudio.tsx:150-194`), so completion/advisory-lock arrival can alter intended order. Partial failures are already reported; do not propose error reporting as absent. Add ordered bulk-create transaction, pending-save guard, link to created playlist and catalogue invalidation. **1–2d**, API cooperation.
6. **P2, meaningful karaoke scoring:** current score compares automatic active-lyric transitions from the backing playhead against cue times (`app/karaoke/page.tsx:92-99,651-655`; `recorder.ts:285-315`), not microphone performance. A silent recording can score well. Label as timing/playback telemetry, or implement opt-in measured vocal alignment with privacy/explainability. **copy 1–2h; real analysis multi-day spike**.
7. **P2, i18n/accessibility consistency:** user badge heading is Persian-only (`app/u/[id]/page.tsx:244`); story still exports JAMIO MUSIC / English title and footer (`app/wrapped/StoryCanvas.tsx:82-86,183`), and artist rank x stays right in English at `166`. Localize these remaining labels and test both directions. Existing locale/theme controls, skip link, keyboard focus trap and reduced-motion code are present; extend, do not propose them as new. **0.5–1d**.
8. **P3, reduced motion:** spectrum fallback runs RAF transforms regardless of motion preference (`components/SpectrumVisualizer.tsx:26-60`) and home lyric auto-scroll explicitly uses smooth behavior (`home-view.tsx:1734-1739,1768-1773`). CSS animation suppression cannot turn off imperative smooth scrolling/RAF. Use the karaoke reduced-motion hook/policy here. **2–4h**.
9. **P3, trustworthy session UI:** consolidate auth state and cancellation across home/header/player/rooms; currently header listens to storage, most page auth hooks only custom same-tab events. Keep all-session revocation, TOTP, export and account deletion already implemented. Add stale-token/error retry and multi-tab sign-out tests. **1–2d**.

## Verification limits / handoff

- No independently exercised UI, audio, service worker, offline, authenticated write, hardware permission, production CSP, or screen-reader path in this reviewer. Findings are source-derived with explicit triggers; browser support-sensitive impacts need cross-browser confirmation.
- No claims of broad visual overflow are made; parent reported none on sampled routes. Cover 404s reported by parent were not attributed to specific ingestion bugs here; ImageFallback already exists.
- No package installation/build/test was run, consistent with delegated scope. Parent owns gate results.
- Read coverage is recorded below. Unread files, including global stylesheet, QR vendor and OG renderer modules, are **not implicitly cleared**. The scope request is exhaustive, but this subreview is not full line-by-line coverage of every file. Large files were read in bounded batches. Two initial combined outputs were truncated: use-resource/use-dialog were subsequently reread fully, and SW was reread fully. No ledger entry relies on the omitted output.

## Coverage ledger

Statuses: **fully read** = entire numbered text entered reviewer context; **unreviewed** = inventoried but no complete content review; binary/assets = inventoried only, no visual/content review. API boundary snippets are sampled and not counted as web coverage. Admin and `.env*` are explicitly excluded.

fully read: 80 text files, unreviewed: 63 text files; total inventoried text files: 143.

| File | Lines | Status |
|---|---:|---|
| `apps/web/Dockerfile` | 36 | unreviewed |
| `apps/web/app/album/loading.tsx` | 8 | unreviewed |
| `apps/web/app/album/opengraph-image.tsx` | 62 | unreviewed |
| `apps/web/app/album/page.tsx` | 258 | fully read |
| `apps/web/app/albums/loading.tsx` | 8 | unreviewed |
| `apps/web/app/albums/page.tsx` | 120 | fully read |
| `apps/web/app/api.ts` | 41 | fully read |
| `apps/web/app/archive/loading.tsx` | 8 | unreviewed |
| `apps/web/app/archive/page.tsx` | 281 | fully read |
| `apps/web/app/artist/[slug]/artist-data.ts` | 50 | fully read |
| `apps/web/app/artist/[slug]/error.tsx` | 11 | unreviewed |
| `apps/web/app/artist/[slug]/layout.tsx` | 48 | fully read |
| `apps/web/app/artist/[slug]/loading.tsx` | 8 | unreviewed |
| `apps/web/app/artist/[slug]/opengraph-image.tsx` | 211 | unreviewed |
| `apps/web/app/artist/[slug]/page.tsx` | 385 | fully read |
| `apps/web/app/audio-graph.ts` | 258 | fully read |
| `apps/web/app/car/loading.tsx` | 8 | unreviewed |
| `apps/web/app/car/page.tsx` | 270 | fully read |
| `apps/web/app/command-palette.tsx` | 363 | fully read |
| `apps/web/app/components/AiMixStudio.tsx` | 382 | fully read |
| `apps/web/app/components/BrandingProvider.tsx` | 120 | fully read |
| `apps/web/app/components/DiscoverShelves.tsx` | 150 | fully read |
| `apps/web/app/components/FARSIFY-LICENSE.md` | 41 | unreviewed |
| `apps/web/app/components/Icons.tsx` | 285 | unreviewed |
| `apps/web/app/components/ImageFallback.tsx` | 31 | fully read |
| `apps/web/app/components/IosInstallBanner.tsx` | 71 | fully read |
| `apps/web/app/components/LiveRadioStrip.tsx` | 68 | fully read |
| `apps/web/app/components/MiniPlayerButton.tsx` | 182 | fully read |
| `apps/web/app/components/MobileBottomNav.tsx` | 54 | fully read |
| `apps/web/app/components/RouteLoading.tsx` | 25 | fully read |
| `apps/web/app/components/SeekClock.tsx` | 28 | fully read |
| `apps/web/app/components/SiteFooter.tsx` | 70 | fully read |
| `apps/web/app/components/SiteHeader.tsx` | 505 | fully read |
| `apps/web/app/components/SpectrumVisualizer.tsx` | 96 | fully read |
| `apps/web/app/components/TrackCard.tsx` | 102 | fully read |
| `apps/web/app/components/WebThemePicker.tsx` | 146 | fully read |
| `apps/web/app/components/confirm-dialog.tsx` | 70 | fully read |
| `apps/web/app/components/pulse-heart.css` | 144 | unreviewed |
| `apps/web/app/components/pulse-heart.tsx` | 348 | unreviewed |
| `apps/web/app/cover-color.ts` | 82 | fully read |
| `apps/web/app/desktop-import.tsx` | 106 | fully read |
| `apps/web/app/embed/track/[id]/loading.tsx` | 8 | unreviewed |
| `apps/web/app/embed/track/[id]/page.tsx` | 170 | fully read |
| `apps/web/app/error-view.tsx` | 40 | unreviewed |
| `apps/web/app/error.tsx` | 11 | unreviewed |
| `apps/web/app/feed/error.tsx` | 11 | unreviewed |
| `apps/web/app/feed/loading.tsx` | 8 | unreviewed |
| `apps/web/app/feed/page.tsx` | 179 | fully read |
| `apps/web/app/global-error.tsx` | 48 | unreviewed |
| `apps/web/app/globals.css` | 3361 | unreviewed |
| `apps/web/app/home-view.tsx` | 1844 | fully read |
| `apps/web/app/i18n.tsx` | 154 | fully read |
| `apps/web/app/install/loading.tsx` | 8 | unreviewed |
| `apps/web/app/install/page.tsx` | 101 | fully read |
| `apps/web/app/karaoke/loading.tsx` | 8 | unreviewed |
| `apps/web/app/karaoke/page.tsx` | 729 | fully read |
| `apps/web/app/karaoke/parts.tsx` | 253 | fully read |
| `apps/web/app/karaoke/recorder.ts` | 316 | fully read |
| `apps/web/app/karaoke/ui.ts` | 28 | fully read |
| `apps/web/app/layout.tsx` | 174 | fully read |
| `apps/web/app/live-updates.tsx` | 87 | fully read |
| `apps/web/app/manifest.ts` | 34 | fully read |
| `apps/web/app/media-routing.ts` | 164 | fully read |
| `apps/web/app/not-found.tsx` | 22 | unreviewed |
| `apps/web/app/page.tsx` | 43 | fully read |
| `apps/web/app/playback-owner.ts` | 325 | fully read |
| `apps/web/app/player-dock.tsx` | 384 | fully read |
| `apps/web/app/player-hooks.ts` | 78 | fully read |
| `apps/web/app/player.tsx` | 2318 | fully read |
| `apps/web/app/playlist/[id]/error.tsx` | 11 | unreviewed |
| `apps/web/app/playlist/[id]/layout.tsx` | 38 | fully read |
| `apps/web/app/playlist/[id]/loading.tsx` | 8 | unreviewed |
| `apps/web/app/playlist/[id]/opengraph-image.tsx` | 222 | unreviewed |
| `apps/web/app/playlist/[id]/page.tsx` | 587 | fully read |
| `apps/web/app/playlist/[id]/playlist-data.ts` | 45 | fully read |
| `apps/web/app/podcasts/[id]/loading.tsx` | 8 | unreviewed |
| `apps/web/app/podcasts/[id]/page.tsx` | 200 | fully read |
| `apps/web/app/podcasts/loading.tsx` | 8 | unreviewed |
| `apps/web/app/podcasts/offline/loading.tsx` | 8 | unreviewed |
| `apps/web/app/podcasts/offline/page.tsx` | 234 | fully read |
| `apps/web/app/podcasts/page.tsx` | 336 | fully read |
| `apps/web/app/profile/export-card.tsx` | 95 | fully read |
| `apps/web/app/profile/lastfm-card.tsx` | 243 | fully read |
| `apps/web/app/profile/loading.tsx` | 8 | unreviewed |
| `apps/web/app/profile/page.tsx` | 921 | fully read |
| `apps/web/app/profile/security/loading.tsx` | 8 | unreviewed |
| `apps/web/app/profile/security/page.tsx` | 381 | fully read |
| `apps/web/app/profile/security/sections.tsx` | 272 | fully read |
| `apps/web/app/qr/QRCode/QR8bitByte.js` | 23 | unreviewed |
| `apps/web/app/qr/QRCode/QRBitBuffer.js` | 39 | unreviewed |
| `apps/web/app/qr/QRCode/QRErrorCorrectLevel.js` | 8 | unreviewed |
| `apps/web/app/qr/QRCode/QRMaskPattern.js` | 11 | unreviewed |
| `apps/web/app/qr/QRCode/QRMath.js` | 45 | unreviewed |
| `apps/web/app/qr/QRCode/QRMode.js` | 7 | unreviewed |
| `apps/web/app/qr/QRCode/QRPolynomial.js` | 67 | unreviewed |
| `apps/web/app/qr/QRCode/QRRSBlock.js` | 299 | unreviewed |
| `apps/web/app/qr/QRCode/QRUtil.js` | 273 | unreviewed |
| `apps/web/app/qr/QRCode/index.js` | 463 | unreviewed |
| `apps/web/app/qr/QrSvg.tsx` | 126 | unreviewed |
| `apps/web/app/qr/README.md` | 28 | unreviewed |
| `apps/web/app/radio-button.tsx` | 79 | unreviewed |
| `apps/web/app/radio/[id]/loading.tsx` | 8 | unreviewed |
| `apps/web/app/radio/[id]/page.tsx` | 186 | fully read |
| `apps/web/app/radio/loading.tsx` | 8 | unreviewed |
| `apps/web/app/radio/page.tsx` | 147 | fully read |
| `apps/web/app/relative-time.ts` | 24 | unreviewed |
| `apps/web/app/resource-state.tsx` | 48 | unreviewed |
| `apps/web/app/robots.ts` | 16 | fully read |
| `apps/web/app/room/error.tsx` | 11 | unreviewed |
| `apps/web/app/room/loading.tsx` | 8 | unreviewed |
| `apps/web/app/room/page.tsx` | 758 | fully read |
| `apps/web/app/search-box.tsx` | 294 | fully read |
| `apps/web/app/sitemap.ts` | 96 | fully read |
| `apps/web/app/sound-panel.tsx` | 223 | unreviewed |
| `apps/web/app/storage.ts` | 52 | fully read |
| `apps/web/app/track-queue-menu.tsx` | 134 | unreviewed |
| `apps/web/app/track/[id]/comments.tsx` | 430 | fully read |
| `apps/web/app/track/[id]/error.tsx` | 11 | unreviewed |
| `apps/web/app/track/[id]/layout.tsx` | 43 | fully read |
| `apps/web/app/track/[id]/loading.tsx` | 8 | unreviewed |
| `apps/web/app/track/[id]/opengraph-image.tsx` | 197 | unreviewed |
| `apps/web/app/track/[id]/page.tsx` | 279 | fully read |
| `apps/web/app/track/[id]/track-data.ts` | 39 | fully read |
| `apps/web/app/u/[id]/error.tsx` | 11 | unreviewed |
| `apps/web/app/u/[id]/loading.tsx` | 8 | unreviewed |
| `apps/web/app/u/[id]/page.tsx` | 347 | fully read |
| `apps/web/app/use-dialog.ts` | 80 | fully read |
| `apps/web/app/use-resource.ts` | 105 | fully read |
| `apps/web/app/voice-search.tsx` | 172 | fully read |
| `apps/web/app/waveform-cache.ts` | 104 | fully read |
| `apps/web/app/waveform-seek.tsx` | 170 | fully read |
| `apps/web/app/wrapped/StoryCanvas.tsx` | 320 | fully read |
| `apps/web/app/wrapped/error.tsx` | 11 | unreviewed |
| `apps/web/app/wrapped/loading.tsx` | 8 | unreviewed |
| `apps/web/app/wrapped/page.tsx` | 248 | fully read |
| `apps/web/e2e/smoke.cjs` | 172 | unreviewed |
| `apps/web/middleware.ts` | 54 | fully read |
| `apps/web/next-env.d.ts` | 6 | unreviewed |
| `apps/web/next.config.mjs` | 109 | fully read |
| `apps/web/package.json` | 29 | fully read |
| `apps/web/public/fonts/README.md` | 8 | unreviewed |
| `apps/web/public/sw.js` | 280 | fully read |
| `apps/web/tsconfig.json` | 35 | unreviewed |

### Other inventoried web assets (not read/visually inspected)
- `apps/web/.turbo/turbo-typecheck.log` — unreviewed asset.
- `apps/web/app/favicon.ico` — unreviewed asset.
- `apps/web/public/apple-touch-icon.png` — unreviewed asset.
- `apps/web/public/cover-placeholder.svg` — unreviewed asset.
- `apps/web/public/fonts/OFL.txt` — unreviewed asset.
- `apps/web/public/fonts/Vazirmatn-Bold.ttf` — unreviewed asset.
- `apps/web/public/icon-192.png` — unreviewed asset.
- `apps/web/public/icon-512.png` — unreviewed asset.
- `apps/web/public/icon.svg` — unreviewed asset.
- `apps/web/tsconfig.tsbuildinfo` — unreviewed asset.

### Adjacent evidence (sampled only)
- `apps/api/src/routes.ts:274-279,516-536` — logout bearer requirement; separate slug/ID track loaders.
- `apps/api/src/comments.ts` and `rooms-ws.ts` — search-result snippets only, not a substantive adjacent audit.


---

## admin-shared-review

# Admin dashboard and shared-package audit — working tree

Repository: `/media/ahmad/Data/mymusic`. Read-only source review, including current working contents, not merely HEAD. No source changes, git writes, installations, build/test runs, credentials, service starts, or production requests were made by this reviewer. Only this scratch report was written. AGENTS.md was not read because the task explicitly excluded the blocked file.

## Verification and severity

All findings below are **static proof**, unless explicitly marked parent-executed. No browser, audio device or database reproduction was performed. P0: none established. Parent reports current-tree root typecheck exit 2 and build exit 1 at the same config nullable-status error; lint/design/tone/token gates pass. Green CI for main `ccc8ee9` is not verification of this modified tree.

## BUGS / ISSUES

### P1 A1 — Current tree cannot typecheck or build (parent-executed)
- Evidence: `apps/web/app/admin/config/page.tsx:272-278,665` declares relay status `number | null` and passes it unchanged into `tr`; `packages/core/src/i18n.ts:126` permits only `string | number` parameter values.
- Trigger: root typecheck or production build against working files, even without visiting the page.
- Impact: release blocker. Parent executed both gates and supplied the failure exits; this reviewer directly read the offending declaration/call.
- Fix: normalize absent status to translated dash/string, or model relay success as a discriminated union with non-null status. Do not weaken the translator type globally.

### P1 A2 — Saving ordinary track metadata silently clears existing lyrics
- Evidence: `apps/web/app/admin/tracks/page.tsx:224,229,449` hydrates editors from public `/tracks`; `apps/api/src/routes.ts:404-406,449` uses public selection, and `apps/api/src/lib.ts:49,60-65,71-74` explicitly excludes syncedLyrics. `apps/web/app/admin/TrackEditor.tsx:29,78-87` initializes missing lyrics to empty and always submits `syncedLyrics: null`; `apps/api/src/admin.ts:739-742` persists that null.
- Trigger: search a track that already has lyrics, change its title/year/cover, click Save without fetching lyrics first.
- Impact: unrelated metadata save deletes persisted lyrics, including manually curated timings.
- Fix: fetch an authorized full edit DTO before enabling Save, or omit lyrics unless the lyrics editor has actually loaded/changed them. Add an integration regression asserting metadata-only edits preserve lyrics.

### P1 A3 — Account switches do not invalidate admin ACL or sensitive reads
- Evidence: `apps/web/app/admin/admin-context.tsx:91-103` updates token state on storage/focus, but `113-117` passes identical `/auth/me` and `/admin/acl` keys whenever both old and new tokens are nonempty. `apps/web/app/use-resource.ts:60-69,96` keys effects only by path and retry nonce; `apps/web/app/api.ts:10-14` reads the new token for later writes.
- Trigger: open admin as A, sign into B in another tab, return to existing admin tab (no reload).
- Impact: the screen retains A's identity, permissions and loaded administrative data while subsequent writes authenticate as B. Server authorization remains authoritative; this is stale privileged display/account confusion, not a proven server ACL bypass.
- Fix: key/remount provider and resources by an auth generation; clear per-user drafts, one-time secrets and pending actions on principal changes and reload ACL.

### P2 A4 — Genre next-page and language changes send the previous state
- Evidence: `apps/web/app/admin/sources/page.tsx:169-193` closes over crawlPage/crawlLang; handlers `702-715`, `750-755`, `804-807` set state then synchronously invoke that old closure.
- Trigger: click Next page after first preview: sends page 1 again; switch to English: query label changes but `lang` remains old; choose a new genre from a later page: sends old page rather than 1.
- Impact: repeated/skipped result pages and wrong-language discovery despite selected UI controls.
- Fix: pass an immutable preview request containing explicit query, mode, page and language. Tests should inspect outgoing payloads after these clicks.

### P2 A5 — Approval identity disappears when navigating to the approval queue
- Evidence: bulk delete keeps approvalId only in component state (`apps/web/app/admin/tracks/page.tsx:113-114,281-301`); duplicate merge likewise (`duplicates/page.tsx:25,41-42,73,88`). Queue instructions tell operators to retain and resend the exact ID (`packages/core/src/messages.ts:881,886-887`), but neither originating page can reopen an existing ID from URL/input/storage.
- Trigger: propose a destructive operation, navigate to Approvals to inspect it, return to original page (or reload).
- Impact: retained proposal is lost; repeating the action without the ID proposes another request rather than executing the approved one. Another admin staying on another device can avoid this, so not all workflows are blocked.
- Fix: persist exact principal-bound plan+approval ID with expiry, or expose a resumable approved-operation link using a server-fetched plan. Never persist credentials.

### P2 A6 — Merge “Undo” restores rows, not the merge
- Evidence: `apps/web/app/admin/duplicates/page.tsx:27-34,111-115` labels quarantine restoration as `deleteUndone`/Undo. Backend `apps/api/src/duplicates.ts:241,249,259,269,289,299-308` moves/deduplicates related records and only snapshots the track row before deletion.
- Trigger: merge tracks then choose Undo.
- Impact: restored duplicate does not regain moved plays/likes/playlist memberships/credits; UI incorrectly claims reversal.
- Fix: label it “Restore removed track rows only” with explicit limitations, or implement a transactional merge journal and real reversal.

### P2 A7 — Admin mutation requests can hang indefinitely
- Evidence: `apps/web/app/admin/admin-fetch.ts:29-35,47-49` uses raw fetch/body reads without an AbortSignal or timeout, whereas shared API client bounds both at `packages/core/src/api-client.ts:118-136`.
- Trigger: server accepts connection then stalls headers or body on an import, backup, save, or restore.
- Impact: busy controls never recover and operation outcome is unknown; reloading/retrying can duplicate non-idempotent work.
- Fix: use bounded shared transport without automatic mutation retries; expose unknown-outcome/reconciliation state and operation IDs for long jobs.

### P2 A8 — Late track search can overwrite newer results and preserve wrong selection
- Evidence: `apps/web/app/admin/tracks/page.tsx:218-230` has no in-flight lock, sequence ID or cancellation. Selection resets when a request starts, not when its result is committed.
- Trigger: start slow search A, then B; B finishes, select a B track; A finishes afterward.
- Impact: visible results revert to A while selected IDs can remain from B; bulk mutations submit `[...]selected` (`255-262,276-285`), even when the displayed selectedCount excludes those IDs (`186`).
- Fix: latest-request-wins generation; bind result/query/selection atomically, intersect IDs at mutation time, disable stale operations.

### P2 A9 — Settings can overwrite live configuration before its read succeeds
- Evidence: `apps/web/app/admin/settings/page.tsx:90,94-96,172-201,339-401` initializes announcement/hosts/mode to empty defaults and renders enabled Save controls without checking cfgRes status; cfgRes errors are never rendered. `122-128` only updates fields when values are truthy.
- Trigger: `/config` is slow/fails while operator opens settings and saves announcement or routing.
- Impact: empty defaults can clear live routing/announcement; server read failures are indistinguishable from empty config. Clearing announcement at `363-367` also clears local text before knowing whether the request succeeded.
- Fix: gate each editor on successful hydration, display ResourceMessage for cfgRes, keep explicit loaded/dirty state, restore authoritative state on failed optimistic changes.

### P2 A10 — Multiple administrative inputs have no accessible name
- Evidence: `apps/web/app/admin/settings/page.tsx:222-265,302-326,342-355,381-392` uses sibling `<span>` captions, not label associations, and no aria-label/title/placeholder on many fields; `TrackEditor.tsx:149,168-175` has an unassociated lyrics label. Source search/select at `sources/page.tsx:567-578` likewise lacks names.
- Trigger: screen-reader user tabs through site identity, Android release or routing settings.
- Impact: fields are announced as unnamed edits/comboboxes and cannot reliably be distinguished.
- Fix: label/htmlFor+id or wrapping labels; give color/text paired controls distinct names; add role/name assertions. Existing localized text can be reused.

### P2 A11 — Closed mobile admin drawer remains keyboard-focusable
- Evidence: `apps/web/app/admin/admin.css:509-523` only translates `.adm-rail` offscreen; nav links remain mounted in `AdminShell.tsx:200-264`. No hidden/inert/tabIndex gating is applied when closed.
- Trigger: viewport <=1000px, drawer closed, keyboard Tab from page start.
- Impact: focus enters invisible offscreen navigation; keyboard users lose their location before reaching content.
- Fix: inert/visibility:hidden while closed on mobile, synchronize with responsive breakpoint, and test focus traversal/return.

### P2 A12 — Artist table rows are flex containers rather than table rows
- Evidence: `apps/web/app/admin/artists/page.tsx:250` applies shared `row` to `<tr>`; `admin-ui.tsx:50` sets `display:flex`, wrap and space-between.
- Trigger: artist table with different-length names/IDs, especially narrow widths.
- Impact: body columns no longer share header column geometry and cells wrap as flex items. This follows CSS layout statically; no screenshot was taken.
- Fix: remove flex row style from tr, keep spacing in td and horizontal scrolling wrapper.

### P2 A13 — Transport marks invalid JSON as successful
- Evidence: `packages/core/src/api-client.ts:148-160` catches parse failure to null yet returns `ok: res.ok`; test `api-client.test.ts:69-72` explicitly enshrines HTTP-200 HTML => ok:true/data:null. `apps/web/app/use-resource.ts:85-93` rejects null data but derives status 'ok' from status 200 (`43-49`).
- Trigger: reverse proxy/login fallback returns HTML 200 for JSON endpoint.
- Impact: read hooks end in ok/null with no error UI and some mutation callers report success despite no valid response body.
- Fix: distinguish expected 204/empty success from invalid content; represent protocol/decode errors and test hook-level error rendering, not only HTTP status.

### P2 A14 — Reordering the queue does not reorder playback when shuffle is off
- Evidence: `packages/core/src/player-engine.ts:153-174` remaps old play-order indices to preserve the complete old sequence, rather than resetting order to range when !shuffle; next walks order (`333-337`). Real controls call move (`apps/web/app/player.tsx:2112,2119`; mobile QueueSheetModal.tsx:110,121).
- Trigger: queue A,B,C, A current; move C above B. Queue becomes A,C,B but order becomes [0,2,1], so Next still plays B.
- Impact: explicit queue reorder is visually applied but ignored by sequential playback. Tests `player-engine.test.ts:146-165` verify visible order/current identity, not the next sequence.
- Fix: when non-shuffled, rebuild range and relocate current position by moved identity; preserve shuffled order only under shuffle. Add next-sequence regression.

### P2 A15 — Source import can claim verified creation after no creation/failure
- Evidence: `apps/web/app/admin/sources/page.tsx:290-305` reports `msgStreamAttached` for any 2xx, including import-batch fallback with failed/imported counts; text says “Stream verified and the track was created” (`packages/core/src/messages.ts:2056`). `apps/api/src/discover.ts:826-827` can return existing:true, and `830-849` can accept an unmeasured resolver fallback. Bulk albums `sources/page.tsx:963-973` discards every per-album error and announces all completed.
- Trigger: reimport an existing track, a direct probe fails but metadata is stored unmeasured, batch import returns imported:0/failed:1, or one album fails.
- Impact: operators believe playback was verified/created when it was not; lost diagnosis and misleading success.
- Fix: consume explicit created/existing/measured/failed result discriminants, display partial failures and retries per item; reserve verified wording for measured success.

### P2 A16 — Failed create actions discard operator input
- Evidence: `apps/web/app/admin/jobs/page.tsx:75-76` resets immediately after starting create; `keys/page.tsx:81-82` resets after createApiKey resolves even on its handled failure (`42-47`).
- Trigger: submit an invalid scope/source job or experience network/server rejection.
- Impact: name, scopes and scheduler settings must be re-entered despite no record being created.
- Fix: have submit helper return success and reset only on confirmed creation, as AdminPostForm already does at `admin-ui.tsx:137`.

### P2 A17 — Approval queue hides most of the destructive plan
- Evidence: `apps/web/app/admin/approvals/page.tsx:138-140` truncates payload after 90 characters without expand/details/title; only a shortened resource ID is shown at `137`.
- Trigger: approve bulk delete or merge with a plan exceeding 90 characters.
- Impact: second reviewer cannot inspect all IDs/targets from the approval UI before approving a destructive operation.
- Fix: expandable complete structured plan with resolved titles/counts and stable IDs; require explicit full-plan review rather than opaque truncated JSON.

## SUGGESTIONS (not claims that existing features are absent)

1. **P1 regression portfolio:** add behavioral admin component/contract tests for A2–A5, A8–A11 and A17, not another source-string-only guard. Existing core tests are substantial, but queue reorder tests miss actual next order; API decode test currently codifies a bad result. UI package tests only cx (`packages/ui/package.json:11`).
2. **P2 extend generated DTO adoption:** users already uses generated response (`admin/types.ts:8,50`), but other pages retain handwritten envelopes. Generated api-types mostly contains path params and lacks typed full admin track-edit/bulk/approval payloads (`packages/api-types/src/index.ts:228-305`). Add response/body schemas then typed endpoint methods; this would expose destructive write hydration drift, not merely rename fields.
3. **P2 unify overlapping config editors:** branding, mobile release, announcement and media routing already exist in both Settings and Config/Branding. Reuse one hydrated, dirty-aware editor per domain instead of maintaining divergent state/error semantics. Correct Settings routing help (`messages.ts:1352,1356,2817,2821`): hosts are proxy exceptions in direct mode, not fallback hosts/client-domain routing; shared resolver explicitly routes matching hosts (`media-routing.ts:96-103`).
4. **P2 accessible design-token consumption:** parity generation exists and parent token gate passes; do not propose building it anew. Extend checks to actual semantic consumption: admin selected navigation and badges use --accent as body text (`admin.css:124-127,390`) despite canonical --accent-text (`design-tokens/colors.ts:13-14,85-91`). Add computed contrast tests for rendered admin surfaces/light theme and custom branding, not just value parity. Shared theme/palette types also widen palette names to string through Record<string,...> (`colors.ts:82,145`), so consider a literal palette map plus boundary validation.
5. **P2 source fixture hardening:** existing sourcer tests cover same-origin posts, traversal slugs, stateful regexes and breaker races. Extend fixtures for HTML-escaped signed MP3 query URLs and parser-to-rjStream slug validation consistency (`sourcer/src/index.ts:174,222-239,390-392`; current SLUG_RE at 102 is stricter than parser capture). These are test ideas, not a demonstrated SSRF exploit; parsing is pure and network containment belongs to API reviewer.
6. **P2 resumable background operations:** current source import/restore workflows are synchronous. Use server operation IDs with per-item progress and outcome reconciliation for long imports/backups, paired with A7 time bounds, instead of simply retrying mutations.

## Scope/coverage ledger

Every file below was read in working-tree form, with line ranges logged. Directories, dependencies, dist output and `.turbo` logs are excluded from source coverage. No scoped source file remains unread. Adjacent files were consulted only for the cited contracts, not audited comprehensively. Search-only adjacent callsites are explicitly listed separately. This is exhaustive reading of the assigned source tree, not exhaustive executable verification or a claim that every possible defect was found.

- **FULL** `apps/web/app/admin/AdminShell.tsx` — 1-443 / 443 lines.
- **FULL** `apps/web/app/admin/TrackEditor.tsx` — 1-184 / 184 lines.
- **FULL** `apps/web/app/admin/admin-context.tsx` — 1-175 / 175 lines.
- **FULL** `apps/web/app/admin/admin-fetch.ts` — 1-67 / 67 lines.
- **FULL** `apps/web/app/admin/admin-ui.tsx` — 1-200 / 200 lines.
- **FULL** `apps/web/app/admin/admin.css` — 1-743 / 743 lines.
- **FULL** `apps/web/app/admin/analytics/page.tsx` — 1-185 / 185 lines.
- **FULL** `apps/web/app/admin/approvals/page.tsx` — 1-175 / 175 lines.
- **FULL** `apps/web/app/admin/artists/page.tsx` — 1-328 / 328 lines.
- **FULL** `apps/web/app/admin/audit/page.tsx` — 1-168 / 168 lines.
- **FULL** `apps/web/app/admin/backups/page.tsx` — 1-217 / 217 lines.
- **FULL** `apps/web/app/admin/branding/page.tsx` — 1-285 / 285 lines.
- **FULL** `apps/web/app/admin/comments/page.tsx` — 1-116 / 116 lines.
- **FULL** `apps/web/app/admin/config/page.tsx` — 1-685 / 685 lines.
- **FULL** `apps/web/app/admin/downloads/page.tsx` — 1-274 / 274 lines.
- **FULL** `apps/web/app/admin/duplicates/page.tsx` — 1-157 / 157 lines.
- **FULL** `apps/web/app/admin/error.tsx` — 1-11 / 11 lines.
- **FULL** `apps/web/app/admin/health/page.tsx` — 1-183 / 183 lines.
- **FULL** `apps/web/app/admin/jobs/page.tsx` — 1-149 / 149 lines.
- **FULL** `apps/web/app/admin/keys/page.tsx` — 1-124 / 124 lines.
- **FULL** `apps/web/app/admin/layout.tsx` — 1-16 / 16 lines.
- **FULL** `apps/web/app/admin/loading.tsx` — 1-13 / 13 lines.
- **FULL** `apps/web/app/admin/metrics/page.tsx` — 1-192 / 192 lines.
- **FULL** `apps/web/app/admin/modules.ts` — 1-100 / 100 lines.
- **FULL** `apps/web/app/admin/page.tsx` — 1-259 / 259 lines.
- **FULL** `apps/web/app/admin/podcasts/page.tsx` — 1-353 / 353 lines.
- **FULL** `apps/web/app/admin/rooms/page.tsx` — 1-87 / 87 lines.
- **FULL** `apps/web/app/admin/rules/page.tsx` — 1-541 / 541 lines.
- **FULL** `apps/web/app/admin/settings/page.tsx` — 1-424 / 424 lines.
- **FULL** `apps/web/app/admin/sources/page.tsx` — 1-1111 / 1111 lines.
- **FULL** `apps/web/app/admin/tracks/page.tsx` — 1-504 / 504 lines.
- **FULL** `apps/web/app/admin/types.ts` — 1-212 / 212 lines.
- **FULL** `apps/web/app/admin/users/page.tsx` — 1-214 / 214 lines.
- **FULL** `apps/web/app/admin/webhooks/page.tsx` — 1-239 / 239 lines.
- **FULL** `packages/api-types/README.md` — 1-103 / 103 lines.
- **FULL** `packages/api-types/package.json` — 1-16 / 16 lines.
- **FULL** `packages/api-types/src/index.ts` — 1-843 / 843 lines.
- **FULL** `packages/api-types/tsconfig.json` — 1-11 / 11 lines.
- **FULL** `packages/core/package.json` — 1-1 / 1 lines.
- **FULL** `packages/core/src/api-client.test.ts` — 1-90 / 90 lines.
- **FULL** `packages/core/src/api-client.ts` — 1-178 / 178 lines.
- **FULL** `packages/core/src/cover-color.test.ts` — 1-85 / 85 lines.
- **FULL** `packages/core/src/cover-color.ts` — 1-175 / 175 lines.
- **FULL** `packages/core/src/dj-transition.test.ts` — 1-39 / 39 lines.
- **FULL** `packages/core/src/dj-transition.ts` — 1-78 / 78 lines.
- **FULL** `packages/core/src/gapless.test.ts` — 1-83 / 83 lines.
- **FULL** `packages/core/src/gapless.ts` — 1-123 / 123 lines.
- **FULL** `packages/core/src/i18n.test.ts` — 1-120 / 120 lines.
- **FULL** `packages/core/src/i18n.ts` — 1-140 / 140 lines.
- **FULL** `packages/core/src/index.test.ts` — 1-21 / 21 lines.
- **FULL** `packages/core/src/index.ts` — 1-73 / 73 lines.
- **FULL** `packages/core/src/jalali.test.ts` — 1-87 / 87 lines.
- **FULL** `packages/core/src/jalali.ts` — 1-216 / 216 lines.
- **FULL** `packages/core/src/loudness.test.ts` — 1-49 / 49 lines.
- **FULL** `packages/core/src/loudness.ts` — 1-37 / 37 lines.
- **FULL** `packages/core/src/lrc.test.ts` — 1-97 / 97 lines.
- **FULL** `packages/core/src/lrc.ts` — 1-119 / 119 lines.
- **FULL** `packages/core/src/media-routing.test.ts` — 1-103 / 103 lines.
- **FULL** `packages/core/src/media-routing.ts` — 1-108 / 108 lines.
- **FULL** `packages/core/src/messages.ts` — 1-2952 / 2952 lines.
- **FULL** `packages/core/src/player-engine.test.ts` — 1-351 / 351 lines.
- **FULL** `packages/core/src/player-engine.ts` — 1-410 / 410 lines.
- **FULL** `packages/core/src/playlist-export.test.ts` — 1-39 / 39 lines.
- **FULL** `packages/core/src/playlist-export.ts` — 1-27 / 27 lines.
- **FULL** `packages/core/src/prefs.test.ts` — 1-62 / 62 lines.
- **FULL** `packages/core/src/prefs.ts` — 1-104 / 104 lines.
- **FULL** `packages/core/src/room-messages.test.ts` — 1-41 / 41 lines.
- **FULL** `packages/core/src/room-messages.ts` — 1-41 / 41 lines.
- **FULL** `packages/core/src/stream-url.test.ts` — 1-42 / 42 lines.
- **FULL** `packages/core/src/stream-url.ts` — 1-38 / 38 lines.
- **FULL** `packages/core/src/variant-picker.test.ts` — 1-95 / 95 lines.
- **FULL** `packages/core/src/variant-picker.ts` — 1-82 / 82 lines.
- **FULL** `packages/core/src/waveform-crossfade.test.ts` — 1-18 / 18 lines.
- **FULL** `packages/core/src/waveform-crossfade.ts` — 1-25 / 25 lines.
- **FULL** `packages/core/src/waveform.test.ts` — 1-87 / 87 lines.
- **FULL** `packages/core/src/waveform.ts` — 1-86 / 86 lines.
- **FULL** `packages/core/tsconfig.json` — 1-1 / 1 lines.
- **FULL** `packages/design-tokens/package.json` — 1-15 / 15 lines.
- **FULL** `packages/design-tokens/src/colors.ts` — 1-145 / 145 lines.
- **FULL** `packages/design-tokens/src/index.ts` — 1-4 / 4 lines.
- **FULL** `packages/design-tokens/src/primitives.ts` — 1-80 / 80 lines.
- **FULL** `packages/design-tokens/src/rn-adapter.ts` — 1-45 / 45 lines.
- **FULL** `packages/design-tokens/src/web-adapter.ts` — 1-125 / 125 lines.
- **FULL** `packages/design-tokens/tsconfig.json` — 1-12 / 12 lines.
- **FULL** `packages/sourcer/package.json` — 1-17 / 17 lines.
- **FULL** `packages/sourcer/src/circuit-breaker.ts` — 1-299 / 299 lines.
- **FULL** `packages/sourcer/src/index.test.ts` — 1-777 / 777 lines.
- **FULL** `packages/sourcer/src/index.ts` — 1-648 / 648 lines.
- **FULL** `packages/sourcer/tsconfig.json` — 1-11 / 11 lines.
- **FULL** `packages/ui/package.json` — 1-21 / 21 lines.
- **FULL** `packages/ui/src/components.tsx` — 1-82 / 82 lines.
- **FULL** `packages/ui/src/cx.test.ts` — 1-15 / 15 lines.
- **FULL** `packages/ui/src/cx.ts` — 1-4 / 4 lines.
- **FULL** `packages/ui/src/index.ts` — 1-3 / 3 lines.
- **FULL** `packages/ui/src/tokens.ts` — 1-105 / 105 lines.
- **FULL** `packages/ui/tsconfig.json` — 1-13 / 13 lines.

### Adjacent reads (not ownership claims)
- `apps/api/src/admin.ts` — 689-755.
- `apps/api/src/discover.ts` — 770-855.
- `apps/api/src/downloads.ts` — 107-155.
- `apps/api/src/duplicates.ts` — 331-386.
- `apps/api/src/lib.ts` — 45-76.
- `apps/api/src/routes.ts` — 385-480.
- `apps/web/app/api.ts` — 1-41.
- `apps/web/app/use-resource.ts` — 1-105.
- Search-only: `apps/web/app/player.tsx` move callsites; `apps/web/app/home-view.tsx` queue buttons; `apps/web/app/playback-owner.ts` command types; `apps/mobile/src/QueueSheetModal.tsx` moveQueue calls; API step-up/account security registrations and duplicate reference-movement statements. An attempted `apps/api/src/artists.ts` lookup found no such path; no artist-response contract claim is based on it.
- Intentionally unread: root files/gates/CI (parent owner), public web (other reviewer), backend implementation beyond cited adjacent snippets (API reviewer), blocked AGENTS.md, credentials, generated cache `.turbo` logs and ignored dependencies/build outputs.
- Original multi-file output truncated within AdminShell's middle; that region was re-read in a smaller 140–265 batch before marking FULL. Other reviewed batches fit tool output caps.

## Files changed
Only `/home/ahmad/.hermes/cache/scratch/audit-2026-12-18/admin-shared-review.md` was created. No repository files were changed by this reviewer. No independent gate/test results are asserted; parent-executed results are clearly attributed above.


---

## native-review

# Native client audit — mobile Android/iOS and desktop Tauri

## Scope and assurance

Read-only static audit of the current working tree at `/media/ahmad/Data/mymusic`, including the untracked `apps/mobile/src/ui/Icon.tsx`. No source modifications, installation, commits, staging, root tests/builds, production calls, credential-file reads or device playback validation were performed. This report is the only artifact written. Parent reports mobile TypeScript and Cargo verification passed; those runs were not performed by this reviewer. Parent also reports the installed phone application is 0.9.36/code109, not a build of the current working tree, and there is no SDK to build it. **No claim below is device/runtime-validated.** Findings are directly traced static defects; behavioral repros below are proposed acceptance tests. No P0 established.

## P1 — address before release

### N01 — Logout never calls the actual playback teardown; audio and private panel state can survive
- Evidence: `apps/mobile/App.tsx:138-141,199-208,531-563`; `apps/mobile/src/usePlayback.ts:1108-1115`; `apps/mobile/src/nativeAudio.ts:246-264`.
- Trigger: play a track, then log out. `unloadSoundRef`, `resetPositionRef`, and `clearLocalStateRef` are initialized null and never assigned anywhere in mobile (confirmed focused search). `usePlayback`'s returned `unloadSound` and `resetPosition` and `useOfflineSync`'s `clearLocalState` are not destructured/wired.
- Impact: auth logout's unload is a resolved no-op. Clearing the queue detaches a native deck without stopping the service by design; the no-current branch explicitly does not stop it. The previous account can remain audible; position and pending/conflict panel state are not reliably reset. A different-account `persistSession` also clears disk caches but never stops/clears the old engine queue.
- Fix: wire the teardown/reset functions into all late-bound refs, invalidate in-flight loads before clearing credentials, explicitly stop native audio even without a current JS deck, and reset queue on account replacement. Test logout during native playback, loading, and user A→B deep-link login.

### N02 — Offline audio and cover downloads send bearer credentials to arbitrary third-party media hosts
- Evidence: `apps/mobile/src/features/offline/useOfflineLibrary.ts:87,108`; `apps/mobile/src/config.ts:100-102,137-150`; compare guarded stream source in `apps/mobile/src/usePlayback.ts:64-71,442-445`.
- Trigger: authenticated listener pins a preview/external podcast or caches a track whose absolute cover URL is on an external host. `cacheCovers` can run during authenticated catalogue reload/start.
- Impact: unconditional `headers: authHeaders()` sends the API bearer token to that host, unlike the normal playback path's explicit origin check. A hostile/corrupted catalogue cover can steal a reusable session.
- Fix: centralize an origin-scoped request builder and attach credentials only to the actual API origin; use token-free CDN/external fetches and verify redirect behavior. Add hostile-cover and preview-pin tests.

### N03 — Exported playback service bypasses controller authorization for raw intents
- Evidence: `apps/mobile/android/app/src/main/AndroidManifest.xml:55-62`; `.../KanzhePlaybackService.kt:103-113,143-176,264-279` (full path under `apps/mobile/android/app/src/main/java/ir/jamiomusic/mobile/`).
- Trigger: another installed app explicitly starts the exported service with the public PLAY/STOP/SEEK/VOLUME/RATE action strings and extras.
- Impact: `MediaSession.Callback.onConnect` trust checks only apply to controller connections, not Android `startService` intents. External apps can replace/stop playback, request arbitrary URIs, or supply invalid rates to `PlaybackParameters` without validation/catch, causing denial of service.
- Fix: separate private intent-control service from exported media-session entry point, or remove custom commands from the exported `onStartCommand` and use authenticated same-UID binder/session commands. Validate URI schemes and all numeric extras independently. Add an external-UID instrumentation test; do not treat onConnect checks as coverage of start intents.

### N04 — Native audio has one item, no service-owned queue or native next/previous bridge
- Evidence: `.../KanzhePlaybackService.kt:87-97,103-118,220-233`; `apps/mobile/src/nativeAudio.ts:174-205`; `apps/mobile/src/usePlayback.ts:690-755`.
- Trigger: track finishes or headset/system next is pressed while React is suspended/destroyed after background/task removal.
- Impact: service only calls `setMediaItem`, never supplies a playlist or Player listener that forwards skip/finish. Auto-advance depends on JS polling and `engine.next`. Media3 notification/controller next/previous operate on an empty native next/previous timeline; the old JS media session is released on handoff (`JamioMediaModule.kt:905-911`). A service surviving the Activity is not enough for continuous queue playback or remote next/previous.
- Fix: put queue/order/repeat and skip handling in Media3, synchronize JS via native state events, and persist a restorable service snapshot. Test lockscreen next/previous and multi-track completion after JS teardown. Also `START_STICKY` (`KanzhePlaybackService.kt:178-180`) cannot restore playback after process death: no item/position is reloaded when restarted with a null intent.

### N05 — Native pause/focus loss is not reconciled into JS; watchdog can undo an intentional pause
- Evidence: `apps/mobile/src/nativeAudio.ts:178-205`; `apps/mobile/src/usePlayback.ts:551-619,993-1033,332-338`.
- Trigger: Media3 controller pauses audio, headphones disconnect, or ExoPlayer pauses for focus loss while React engine still says playing.
- Impact: poll publishes `isPlaying=false`, but status handler only mirrors position/buffering, not actual play intent. After 20 seconds of stationary position the watchdog calls `playAsync`, or foreground code resumes it, undoing a remote pause/noisy-device protection and potentially restarting on speaker. UI also remains misleadingly playing.
- Fix: distinguish native user/focus pause from buffering/stall, synchronize engine state from native playWhenReady and change reasons, and never auto-resume a deliberate remote/noisy pause.

### N06 — Server changes reuse existing credentials and account/queue state on a different trust domain
- Evidence: `apps/mobile/src/config.ts:57-75,84-91`; `apps/mobile/src/SetupScreen.tsx:56-60`; `apps/mobile/App.tsx:626-631`; `apps/mobile/src/features/authentication/useAuthSession.ts:156-169`.
- Trigger: signed-in user changes API origin in Settings; or a saved self-hosted instance is unreachable and boot silently falls back to bundled `kanzhe.ir`.
- Impact: active base changes globally without clearing/namespacing the token, cached user, queued mutations, CDN choice or queue. Subsequent authenticated operations send the old server's token to a different server; queued work may replay against unrelated IDs. `serverReady` can remain true, so origin-dependent effects do not all rerun.
- Fix: make server identity explicit state, namespace sessions/caches/queued operations by canonical origin, require reauthentication on origin change, cancel old requests and clear routing; do not silently transfer authenticated sessions during fallback.

### N07 — Kid PIN can be removed or replaced without the old PIN
- Evidence: `apps/mobile/src/screens/SocialProfileScreen.tsx:224-233,687-694`; `apps/mobile/src/screens/SettingsModal.tsx:629-680`; profile guard in `useAuthSession.ts:171-184`.
- Trigger: child opens Settings from the always-visible settings control, clears the configured PIN (or overwrites it with a known value), then selects an adult profile.
- Impact: profile-switch PIN verification and persisted attempt limits are bypassed through ordinary UI.
- Fix: require verified current PIN/recent parental authorization for changing/removing an existing PIN and security-sensitive settings; pass active profile/authorization into Settings and enforce in a shared mutation API, not only picker UI.

### N08 — In-flight downloads can repopulate previous account's files after logout/reset
- Evidence: `apps/mobile/src/features/offline/useOfflineLibrary.ts:62-70,73-98`; `apps/mobile/src/direct-downloads.ts:20-68,93-95`; `apps/mobile/src/features/library/playlistActions.ts:57-65`; `useAuthSession.ts:340-359,389-398`.
- Trigger: start a pin/direct download or playlist batch as A and log out/sign into B before it finishes.
- Impact: pinGeneration only guards initial manifest restore, not downloads. Completion re-appends A's pin and writes its manifest after clear; direct downloads/batches have no owner generation/cancellation and can recreate files after cleanup. This defeats claimed shared-device isolation.
- Fix: capture account+origin generation, cancel all owned transfer handles and batch loops on reset, stage into generation-specific temporary paths, and validate ownership immediately before atomic publish/manifest write.

## P2 — correctness, parity and UX

### N09 — Podcast taps always select the first episode (double synthetic prefix)
- Evidence: `apps/mobile/src/screens/PodcastsScreen.tsx:141-144,219-228,300-314`; `apps/mobile/App.tsx:720-730`.
- Trigger: tap an episode other than the first or re-tap the current episode.
- Impact: screen passes a Track whose id is already `pod-<id>`, but App builds `pod-${ep.id}` again. Lookup searches `pod-pod-...`, fails and falls back to index zero; restart-current comparison never matches.
- Fix: use the passed Track.id unchanged. Test second/third episode, current-episode restart, and bookmarked playback.

### N10 — Repeat-one/off are overridden by mobile end-of-track fallback
- Evidence: `apps/mobile/src/usePlayback.ts:699-741`; shared contract confirmed in `packages/core/src/player-engine.ts:326-350`.
- Trigger: finish a track with repeat-one, or finish the last track with repeat-off, while catalogue has another track.
- Impact: engine correctly retains same ID (repeat-one) or pauses on last ID (repeat-off), but mobile detects unchanged ID and replaces queue with catalogue tracks, then unconditionally plays. Explicit repeat choice is ignored. Fallback also bypasses the autoplay preference.
- Fix: branch by repeat mode and actual queue exhaustion before fallback; only extend when autoplay is enabled, repeat-one rewinds same source, repeat-off remains stopped.

### N11 — Turning off endless autoplay does not stop Auto-DJ appending
- Evidence: `apps/mobile/src/features/playback/useAutoDj.ts:23-35`; Settings toggle `screens/SettingsModal.tsx:441-455`.
- Trigger: disable endless autoplay, then play the final queued catalogue song.
- Impact: hook never reads/subscribes to `autoPlayEndless`, so radio rows are appended anyway. Late radio response can also append into an unrelated newly selected queue.
- Fix: honor the setting and use queue/track generation cancellation before enqueueing results.

### N12 — Android native playback drops the HTTP authorization contract
- Evidence: `apps/mobile/src/usePlayback.ts:435-445,479-494`; `apps/mobile/src/nativeAudio.ts:22-30,285-307`; `.../KanzhePlaybackService.kt:83-86,220-233`.
- Trigger: play a protected stream that works with bearer headers on expo-av.
- Impact: native bridge has no headers field, factory no default request properties, so protected endpoints fail although JS source builder supports auth. This is a bridge contract defect, not a claim all public streams require auth.
- Fix: pass tightly origin-scoped headers into native handoff/media source creation; do not attach tokens to third-party hosts. Separately, apply saved rate/volume when creating a fresh service/player: the native handoff does not accept them, unlike expo-av loadOpts. A single existing ExoPlayer can retain its rate across track changes, so a per-track reset is not established.

### N13 — Superseded resolver load can replace the audible native track
- Evidence: `apps/mobile/src/usePlayback.ts:419-422,475-491,523`; `apps/mobile/src/nativeAudio.ts:305-311,259-264`.
- Trigger: tap resolver track A (warmup up to 20s), then tap B while A's warmup is pending.
- Impact: no generation/cancel check between awaited warmup and side-effectful `createNativeDeck`. Stale A still sends PLAY after B; final generation check only unloads a deck without stopping the native service. UI can show B while A becomes audible.
- Fix: recheck generation after every await and before native mutations; serialize native handoffs with request IDs acknowledged by service so obsolete commands cannot win.

### N14 — Account-owned playlist fetches have no cleanup or stale-account guard
- Evidence: `apps/mobile/src/features/library/usePlaylists.ts:88-123` and async create/blend `40-86`.
- Trigger: slow A playlist load/create completes after logout or B login.
- Impact: old response repopulates A playlists in B's UI, writes cache after clear, or stale 401 invokes requestReauth and signs out B. Unlike useAccountLikes, effect has no cancelled flag.
- Fix: capture session/origin generation, abort on cleanup, and check before state/cache writes or reauth. Apply same pattern to room loads and mutations (`useRooms.ts:45-76,90-143`); activeRoomId/partyQueue are not reset when token changes.

### N15 — Offline replay can indefinitely block persistence and logout
- Evidence: `apps/mobile/offline-actions.ts:24-29,372-373,461-462,519-525`; `apps/mobile/src/useOfflineSync.ts:133-137`; `useAuthSession.ts:389-398`.
- Trigger: fetch stalls on a broken connection during replay.
- Impact: replay holds global storageLock across network requests without any AbortSignal/deadline. Enqueue, deferred release and clearOfflineActions wait behind it. Logout awaits clearOfflineActions before keychain deletion, so persisted credential cleanup can hang. Immediate send also waits unbounded instead of reliably falling back to queue.
- Fix: finite request deadlines; move network outside the short file RMW critical section with versioned merge, cancellation/account generation checks, and finally-release semantics. Delete local credentials promptly independent of a network/storage replay lock.

### N16 — iOS receives Android APK update UI and downloads
- Evidence: `apps/mobile/src/features/settings/useAppUpdate.ts:5,36-45,59-81`; `apps/mobile/App.tsx:181-183,654-663`; `screens/SettingsModal.tsx:162-176,747-756`.
- Trigger: iOS app starts/checks updates when server advertises newer Android code.
- Impact: no Platform.OS guard; both automatic banner and Settings compare Android version codes and offer an APK. iOS can download an unusable APK and open its URL instead of an App Store/TestFlight flow.
- Fix: Android-only hook/UI or per-platform signed metadata/store links. Also verify URL scheme/origin, HTTP success, expected package identity/version/signature and artifact digest before launching APK install; Android's installer signature enforcement must not be misrepresented as absent, but current app accepts any storage APK and arbitrary server download/fallback URL.

### N17 — Explicit offline-only playback still triggers network warmup/preload and can leave old native audio playing
- Evidence: `apps/mobile/src/usePlayback.ts:423-429,620-655`; `src/features/playback/useAutoDj.ts:23-35`.
- Trigger: play local/pinned audio with offlineOnly on; or select an unpinned row while a native row is playing.
- Impact: prefetch/resolve and iOS preload ignore offlineOnly (even next pinned items can cause server prefetch); Auto-DJ also requests radio. In disallowed-row branch the previous native deck has already been detached and `soundRef=null`, so `engine.pause()` may have no deck to pause and old audio continues under a different row.
- Fix: apply one offline policy before all network work, retain/stop the active native deck before rejecting a transition, and keep UI intent and audible source aligned. Distinguish the separate mutation-only offlineMode toggle explicitly.

### N18 — Wi-Fi quality is forced to 128 whenever cellular preference is 128; iOS never detects cellular
- Evidence: `apps/mobile/src/settings-store.ts:58-64,70-73`; `src/usePlayback.ts:45-50`; `src/network.ts:20,54-61`; iOS plugin exports only now-playing/progress/clear methods.
- Trigger: Wi-Fi=320/cellular=128, then stream on Wi-Fi; or use iOS cellular with default settings.
- Impact: cellular preference enables global Data Saver, which overrides every transport to 128. iOS cached transport remains `other` so it chooses Wi-Fi quality and can consume high cellular data.
- Fix: separate explicit global data-saver setting from per-network preference; implement iOS NWPathMonitor/React Native transport bridge and honor metering conservatively.

### N19 — Offline likes disappear after restart and liked list is limited to loaded catalogue page
- Evidence: `apps/mobile/src/features/library/useAccountLikes.ts:35-60`; `src/screens/LibraryScreen.tsx:254-255`; `src/features/library/useCatalogue.ts:96-103`.
- Trigger: cold start offline after successful likes were already synchronized, or like a song outside the first catalogue page.
- Impact: serverIds starts empty and there is no persisted server likes snapshot; only pending intents survive. Hook discards returned Track rows and stores IDs, then Library filters only loaded `tracks`, so valid liked songs outside that page cannot appear/play there.
- Fix: persist an account+origin scoped full liked-track snapshot, overlay queued intents, and render those tracks independently of catalogue pagination.

### N20 — Library albums and search silently truncate with no pagination affordance
- Evidence: `apps/mobile/src/screens/LibraryScreen.tsx:282-295,333-338,844-855`; `screens/ExploreScreen.tsx:301,659-704`.
- Trigger: catalogue has >100 albums or a search has >40 matches.
- Impact: album badge can display server total but only first 100 are reachable; search requests 60 but renders first 40 without load-more. This is an implemented browser with an unreachable-tail gap, not an absent search/album feature.
- Fix: cursor/offset pagination with virtualized results and explicit loading/error/end states.

### N21 — Screen-reader adjustable scrubbers cannot actually be adjusted
- Evidence: `apps/mobile/src/NowPlayingBar.tsx:230-250`; `src/NowPlayingModal.tsx:1460-1483`.
- Trigger: VoiceOver/TalkBack increment/decrement on the announced adjustable control.
- Impact: role/value exist but no accessibilityActions/onAccessibilityAction handlers; seeking requires pointer coordinates. New untracked Icon wrapper correctly hides decorative glyphs, but that does not supply actionable semantics.
- Fix: implement increment/decrement seek actions, value text, clamping and disabled state when duration unknown; retain decorative icon wrapper and test assistive navigation rather than reverting it.

### N22 — MainActivity skips mandatory superclass destruction on fallback playback
- Evidence: `apps/mobile/android/app/src/main/java/ir/jamiomusic/mobile/MainActivity.kt:59-64`; fallback `JamioPlaybackService.kt:103-104`.
- Trigger: Activity destruction while legacy expo-av foreground service reports playing.
- Impact: `onDestroy` returns without `super.onDestroy`; Android Activity lifecycle requires superclass invocation and can throw SuperNotCalledException; React/native activity cleanup is also skipped. This is primarily fallback path because normal native handoff stops legacy service.
- Fix: always call super and keep playback independent in a lifecycle-safe service/host ownership model, not by skipping Android lifecycle.

### D01 — Desktop macOS advertised Cmd shortcuts are actually registered as Ctrl
- Evidence: `apps/desktop/src-tauri/src/main.rs:63-67,80-81,483-487`; `apps/desktop/README.md:100-108`.
- Trigger: use advertised Cmd+Alt transport/show while window unfocused on macOS.
- Impact: menu accelerator uses Cmd, but global shortcut uses CONTROL on every platform. Advertised key fails globally and hidden-window restore shortcut differs from documented behavior.
- Fix: cfg-select SUPER on macOS and CONTROL elsewhere; use a single source for menu/global binding and test platform mapping.

### D02 — Discord IPC writer never reads responses/handles ping or close
- Evidence: `apps/desktop/src-tauri/src/main.rs:370-405`.
- Trigger: prolonged presence updates, Discord protocol ping/close, or a socket that stops reading.
- Impact: worker only writes; it does not consume handshake/SET_ACTIVITY replies or implement PING/PONG. Buffers can fill and block write_all (no timeout); unbounded mpsc queue grows while main command continues returning success. Presence can silently disappear and memory/work accumulate.
- Fix: protocol-complete framed reader/event loop with bounded timeouts/channel and latest-value coalescing, reconnect/backoff, explicit clear on disabled/stop. Note set_discord_presence returns enqueue success, not evidence Discord accepted presence.

## Verified-gap ideas (not duplicated as missing existing features)
- **P1 regression portfolio:** add native instrumentation tests for external service intents, remote next/pause, end-of-track with JS suspended, app task removal/reopen/process restart, headphones unplugged and audio focus loss. Existing Tauri TS tests are source-string contract tests, not native runtime checks (`apps/desktop/scripts/menu-contract.test.ts:24-44,85-107`). Parent compile success does not cover these behaviors.
- **P2 one account/origin generation abstraction:** use it for downloads, queued replay, login completion, playlist/room requests and server change. This closes a verified recurring class rather than inventing a new subsystem.
- **P2 one audio-settings owner:** Settings EQ persists millibels through `equalizer.ts:55-65`, while player tools apply a separate normalized route profile (`NowPlayingModal.tsx:239-248,944-950`). The next load reapplies global settings, overwriting tool EQ; consolidate models/persistence and refresh controls from real device bands.
- **P2 durable Android sleep/stop:** sleep timer and stop-after-track currently depend on JS timers/polls (`NowPlayingModal.tsx:299-333`, `usePlayback.ts:690-697`); move deadline and stop-after semantics into service and reconcile after resume. They already exist in UI; the gap is suspended-JS reliability.
- **P2 bound and serialize iOS artwork state:** generated Swift mutates nowPlayingInfo from URLSession background callback and RN methods while main queue reads it (`plugins/withIosNowPlaying.js:70-105`); use one serial/main actor, cancel old requests, clear artwork when cover becomes null/local URI. No Xcode/runtime validation performed.
- **P2 offline download lifecycle:** add progress/cancel/retry and atomic .part publish instead of presenting partially downloaded files as playable via directory listing (`direct-downloads.ts:40-43,75-84`). Use full collision-resistant IDs, not six-character prefix (`39`). Android sharing currently shares a content URI as text (`102-105`), not an ACTION_SEND attachment/grant; implement real file sharing with a typed native/Expo sharing contract.
- **P2 honest recovery UX:** return explicit success/failure from playlist creation/import helpers; Library clears inputs on resolved promises even when helpers caught failure (`LibraryScreen.tsx:639-642,669-671`; `usePlaylists.ts:57-62`; `playlistActions.ts:31-42`). Preserve input and show retry. Podcast detail load also retains old episodes on failure (`PodcastsScreen.tsx:118-133`); clear and generation-guard selected-show state.
- **P2 deep-link auth hardening:** `useDeepLinks.ts:100-108` accepts any valid token-bearing custom-scheme callback without a pending-login nonce/PKCE binding. Use short-lived one-use code exchange tied to the initiating app transaction and verified app/universal links. Catch malformed `decodeURIComponent` at `78` to avoid unhandled promise rejection. API token issuance/redirect policy belongs to backend reviewer.
- **P2 strengthen desktop runtime tests:** evaluate scripts against mounted/missing transport controls (actual handler is in web `player.tsx`, while test only reads page/player-dock); test restored minimized window unminimize (`main.rs:120-124` lacks second-instance handler's `unminimize` at `452`), folder command origin/root failures with temporary symlink fixtures, and long-running Discord protocol behavior. Local-only import is intentional and documented, not a security flaw/absent unrestricted import feature.

## Coverage ledger

“Fully read” means all text lines were returned and inspected in bounded batches, not runtime verified. “Partial” lists the ranges actually read. “Unread” files were only inventoried/line-counted or encountered by focused search; binary assets were not visually inspected. The scope was finalized early on parent instruction; not every file was read. Native source and bridge lifecycle were prioritized over remaining UI/styles/resources and generated locks. AGENTS.md was not read as instructed; no credentials were opened.

Inventory: 155 tracked/untracked files; 70 fully read; 3 partially read; 82 unread/inventoried (including binaries/generated files).

### Fully read

- `apps/desktop/README.md`
- `apps/desktop/dist/index.html`
- `apps/desktop/package.json`
- `apps/desktop/scripts/audio-extensions.test.ts`
- `apps/desktop/scripts/config.test.ts`
- `apps/desktop/scripts/menu-contract.test.ts`
- `apps/desktop/src-tauri/Cargo.toml`
- `apps/desktop/src-tauri/capabilities/default.json`
- `apps/desktop/src-tauri/src/main.rs`
- `apps/desktop/src-tauri/tauri.conf.json`
- `apps/mobile/App.tsx`
- `apps/mobile/android/app/build.gradle`
- `apps/mobile/android/app/src/main/AndroidManifest.xml`
- `apps/mobile/android/app/src/main/java/ir/jamiomusic/mobile/JamioMediaModule.kt`
- `apps/mobile/android/app/src/main/java/ir/jamiomusic/mobile/JamioMediaPackage.kt`
- `apps/mobile/android/app/src/main/java/ir/jamiomusic/mobile/JamioPlaybackService.kt`
- `apps/mobile/android/app/src/main/java/ir/jamiomusic/mobile/JamioWidgetProvider.kt`
- `apps/mobile/android/app/src/main/java/ir/jamiomusic/mobile/KanzhePlaybackService.kt`
- `apps/mobile/android/app/src/main/java/ir/jamiomusic/mobile/MainActivity.kt`
- `apps/mobile/android/app/src/main/java/ir/jamiomusic/mobile/MainApplication.kt`
- `apps/mobile/android/app/src/main/res/xml/file_paths.xml`
- `apps/mobile/android/app/src/main/res/xml/network_security_config.xml`
- `apps/mobile/app.json`
- `apps/mobile/eas.json`
- `apps/mobile/offline-actions.ts`
- `apps/mobile/package.json`
- `apps/mobile/plugins/withIosNowPlaying.js`
- `apps/mobile/src/AuthScreen.tsx`
- `apps/mobile/src/NowPlayingBar.tsx`
- `apps/mobile/src/NowPlayingModal.tsx`
- `apps/mobile/src/RecapModal.tsx`
- `apps/mobile/src/SetupScreen.tsx`
- `apps/mobile/src/api.ts`
- `apps/mobile/src/config.ts`
- `apps/mobile/src/data-saver.ts`
- `apps/mobile/src/direct-downloads.ts`
- `apps/mobile/src/equalizer.ts`
- `apps/mobile/src/features/authentication/useAdminCapabilities.ts`
- `apps/mobile/src/features/authentication/useAuthSession.ts`
- `apps/mobile/src/features/library/playlistActions.ts`
- `apps/mobile/src/features/library/useAccountLikes.ts`
- `apps/mobile/src/features/library/useCatalogue.ts`
- `apps/mobile/src/features/library/usePlaylists.ts`
- `apps/mobile/src/features/navigation/useDeepLinks.ts`
- `apps/mobile/src/features/offline/offline-cache.ts`
- `apps/mobile/src/features/offline/useOfflineLibrary.ts`
- `apps/mobile/src/features/playback/useAutoDj.ts`
- `apps/mobile/src/features/playback/useDeviceSync.ts`
- `apps/mobile/src/features/settings/UpdateBanner.tsx`
- `apps/mobile/src/features/settings/useAppUpdate.ts`
- `apps/mobile/src/features/social/useRooms.ts`
- `apps/mobile/src/kid-lock.ts`
- `apps/mobile/src/media-session.ts`
- `apps/mobile/src/nativeAudio.ts`
- `apps/mobile/src/network.ts`
- `apps/mobile/src/podcast-resume.ts`
- `apps/mobile/src/recent-history.ts`
- `apps/mobile/src/rtl.ts`
- `apps/mobile/src/screens/DetailSheets.tsx`
- `apps/mobile/src/screens/ExploreScreen.tsx`
- `apps/mobile/src/screens/PodcastsScreen.tsx`
- `apps/mobile/src/screens/SettingsModal.tsx`
- `apps/mobile/src/screens/SocialProfileScreen.tsx`
- `apps/mobile/src/settings-store.ts`
- `apps/mobile/src/ui/Icon.tsx`
- `apps/mobile/src/ui/index.tsx`
- `apps/mobile/src/ui/tokens.ts`
- `apps/mobile/src/useOfflineSync.ts`
- `apps/mobile/src/usePlayback.ts`
- `apps/mobile/src/version.ts`

### Partially read

- `apps/mobile/src/screens/HomeScreen.tsx`: 1-390 of 1003 lines
- `apps/mobile/src/screens/LibraryScreen.tsx`: 1-450, 451-858 of 859 lines
- `apps/mobile/src/screens/MobileAdminSheet.tsx`: 1-350 of 630 lines

### Unread / inventoried only

- `apps/desktop/src-tauri/Cargo.lock`
- `apps/desktop/src-tauri/build.rs`
- `apps/desktop/src-tauri/icons/128x128.png`
- `apps/desktop/src-tauri/icons/128x128@2x.png`
- `apps/desktop/src-tauri/icons/32x32.png`
- `apps/desktop/src-tauri/icons/icon.icns`
- `apps/desktop/src-tauri/icons/icon.ico`
- `apps/desktop/src-tauri/icons/icon.png`
- `apps/mobile/android/.gitignore`
- `apps/mobile/android/app/proguard-rules.pro`
- `apps/mobile/android/app/src/debug/AndroidManifest.xml`
- `apps/mobile/android/app/src/main/res/drawable-hdpi/splashscreen_logo.png`
- `apps/mobile/android/app/src/main/res/drawable-mdpi/splashscreen_logo.png`
- `apps/mobile/android/app/src/main/res/drawable-xhdpi/splashscreen_logo.png`
- `apps/mobile/android/app/src/main/res/drawable-xxhdpi/splashscreen_logo.png`
- `apps/mobile/android/app/src/main/res/drawable-xxxhdpi/splashscreen_logo.png`
- `apps/mobile/android/app/src/main/res/drawable/ic_launcher_background.xml`
- `apps/mobile/android/app/src/main/res/drawable/jamio_widget_bg.xml`
- `apps/mobile/android/app/src/main/res/drawable/rn_edit_text_material.xml`
- `apps/mobile/android/app/src/main/res/layout/jamio_widget.xml`
- `apps/mobile/android/app/src/main/res/mipmap-anydpi-v26/ic_launcher.xml`
- `apps/mobile/android/app/src/main/res/mipmap-anydpi-v26/ic_launcher_round.xml`
- `apps/mobile/android/app/src/main/res/mipmap-hdpi/ic_launcher.webp`
- `apps/mobile/android/app/src/main/res/mipmap-hdpi/ic_launcher_foreground.webp`
- `apps/mobile/android/app/src/main/res/mipmap-hdpi/ic_launcher_round.webp`
- `apps/mobile/android/app/src/main/res/mipmap-mdpi/ic_launcher.webp`
- `apps/mobile/android/app/src/main/res/mipmap-mdpi/ic_launcher_foreground.webp`
- `apps/mobile/android/app/src/main/res/mipmap-mdpi/ic_launcher_round.webp`
- `apps/mobile/android/app/src/main/res/mipmap-xhdpi/ic_launcher.webp`
- `apps/mobile/android/app/src/main/res/mipmap-xhdpi/ic_launcher_foreground.webp`
- `apps/mobile/android/app/src/main/res/mipmap-xhdpi/ic_launcher_round.webp`
- `apps/mobile/android/app/src/main/res/mipmap-xxhdpi/ic_launcher.webp`
- `apps/mobile/android/app/src/main/res/mipmap-xxhdpi/ic_launcher_foreground.webp`
- `apps/mobile/android/app/src/main/res/mipmap-xxhdpi/ic_launcher_round.webp`
- `apps/mobile/android/app/src/main/res/mipmap-xxxhdpi/ic_launcher.webp`
- `apps/mobile/android/app/src/main/res/mipmap-xxxhdpi/ic_launcher_foreground.webp`
- `apps/mobile/android/app/src/main/res/mipmap-xxxhdpi/ic_launcher_round.webp`
- `apps/mobile/android/app/src/main/res/values-night/colors.xml`
- `apps/mobile/android/app/src/main/res/values/colors.xml`
- `apps/mobile/android/app/src/main/res/values/strings.xml`
- `apps/mobile/android/app/src/main/res/values/styles.xml`
- `apps/mobile/android/app/src/main/res/xml/jamio_widget_info.xml`
- `apps/mobile/android/app/src/main/res/xml/shortcuts.xml`
- `apps/mobile/android/build.gradle`
- `apps/mobile/android/gradle.properties`
- `apps/mobile/android/gradle/wrapper/gradle-wrapper.jar`
- `apps/mobile/android/gradle/wrapper/gradle-wrapper.properties`
- `apps/mobile/android/gradlew`
- `apps/mobile/android/gradlew.bat`
- `apps/mobile/android/settings.gradle`
- `apps/mobile/assets/adaptive-icon.png`
- `apps/mobile/assets/fonts/OFL-Vazirmatn.txt`
- `apps/mobile/assets/fonts/Vazirmatn-Bold.ttf`
- `apps/mobile/assets/fonts/Vazirmatn-ExtraBold.ttf`
- `apps/mobile/assets/fonts/Vazirmatn-Medium.ttf`
- `apps/mobile/assets/fonts/Vazirmatn-Regular.ttf`
- `apps/mobile/assets/fonts/Vazirmatn-SemiBold.ttf`
- `apps/mobile/assets/icon.png`
- `apps/mobile/assets/splash.png`
- `apps/mobile/babel.config.js`
- `apps/mobile/index.js`
- `apps/mobile/metro.config.js`
- `apps/mobile/src/AppErrorBoundary.tsx`
- `apps/mobile/src/BottomTabs.tsx`
- `apps/mobile/src/BrandSplash.tsx`
- `apps/mobile/src/CoverArt.tsx`
- `apps/mobile/src/EqualizerBars.tsx`
- `apps/mobile/src/OfflinePanel.tsx`
- `apps/mobile/src/QueueSheetModal.tsx`
- `apps/mobile/src/RoomPanel.tsx`
- `apps/mobile/src/ShareCardModal.tsx`
- `apps/mobile/src/audio-profiles-store.ts`
- `apps/mobile/src/credits.ts`
- `apps/mobile/src/i18n.tsx`
- `apps/mobile/src/persian.ts`
- `apps/mobile/src/screens/ListeningStatsModal.tsx`
- `apps/mobile/src/strings.ts`
- `apps/mobile/src/styles.ts`
- `apps/mobile/src/theme.ts`
- `apps/mobile/src/types.ts`
- `apps/mobile/src/ui/reduced-motion.ts`
- `apps/mobile/tsconfig.json`

### Adjacent contracts sampled only

- `packages/core/src/player-engine.ts:322-410` read to validate repeat/next semantics; shared code belongs to another reviewer.
- Focused search snippets in `apps/web/app/player.tsx` confirm native transport event handler and Discord invocation exist; full web runtime/IPC policy belongs to web reviewer.
- Focused mobile-wide symbol searches validated absent late-ref assignments and absence of native service queue/event listeners; searches are not a substitute for unread-file coverage.

## Handoff / verification needed

Parent should spot-check P1 citations and combine with backend/web findings, especially endpoint authentication and OAuth code exchange policy. Execute device tests only against a build of this working tree when SDK/hardware permits; installed APK does not establish current-source behavior. No issue is claimed fixed. Repository source remains untouched.


---

## infra-review

# Infrastructure / database / automation audit — 2026-12-18

Read-only review of the current working tree at `/media/ahmad/Data/mymusic`. No source changes, installs, root builds/tests, production access or database mutations were performed by this reviewer. All severity items below are directly located in source; runtime exploitability is qualified where not exercised. Existing modified/untracked files were preserved. No P0 identified in this partition.

## BUGS / ISSUES

### P1 — Restore order is not dependency-safe (API and CLI)
- `apps/api/src/backup.ts:42-48` places TrackArtist **before Track**, despite `apps/api/prisma/schema.prisma:125-129` requiring TrackArtist.trackId → Track.id. `apps/api/scripts/restore-backup.ts:70-79` and `apps/api/src/backup.ts:534-542` both replay that list in order. A nonempty credits snapshot fails on an empty target; CLI has already inserted users/artists and is nontransactional, API restore rolls back. Read-only dependency-order probe computed this exact violation.
- `apps/api/src/backup.integration.test.ts:98-103` only reinserts already-existing Track rows, while `:120-143` tests restore dry-run. Neither exercises a full fresh restore or credits. Fix order to User/Artist/Track/TrackArtist, make CLI transactional or reuse restore service, and perform encrypted + plaintext fresh-database round trips including all relations.

### P1 — SQL rollback cannot actually restore the predeploy database
- `scripts/deploy.sh:84` writes ordinary pg_dump (no clean/drop); `:96-101` pipes it into the still-populated DB with psql, swallows errors and claims restoration. Existing tables/rows collide; new schema objects and migration history remain. Live API is not quiesced, so this also races writes. `scripts/rollback.sh:39-41` repeats this and says it overwrites rows, but ordinary INSERT/COPY into existing data does not overwrite.
- Fix: enter maintenance mode; restore tested custom-format dumps into a fresh DB, validate then swap, or use an explicitly destructive clean restore with ON_ERROR_STOP, correct version alignment and verified health. Never suppress failed rollback. Prefer backward-compatible expand/contract migrations and immutable prior images.

### P1 — Deploy can announce success for unhealthy or absent containers
- `scripts/deploy.sh:114-124`: `grep -cv healthy` treats **unhealthy** as healthy because it contains that substring; empty docker output also yields zero. Safe synthetic shell probe returned bad-count=0 for `music-api-1 ... (unhealthy)`. It then prunes old images.
- Fix inspect exact expected api/web container IDs and `.State.Health.Status == healthy`, verify both exist/running and readiness HTTP, then prune only after success and retention policy.

### P1 — Fresh-host deployment archive lacks required workspace manifests
- `scripts/deploy.sh:60-66` packages apps/api, apps/web, packages only; `apps/api/Dockerfile:29-32` and `apps/web/Dockerfile:6-9` COPY apps/desktop/package.json and apps/mobile/package.json. Thus a fresh host cannot build this archive; an old host silently uses stale manifests. `scripts/deploy-prod.ps1:22` has the same app omission and also omits compose/.dockerignore.
- Fix package all needed manifests or deploy a tracked-source release / immutable images; test archive extraction into an empty directory and Docker build in CI. Snapshot failures at deploy.sh:82-83 are suppressed; require a validated backup before modifying the tree. Failed scp retries :71-74 also fall through instead of aborting; use a success flag and unique checksummed upload path.

### P1 — Destructive dedupe script discards user data
- `apps/api/scripts/dedupe-tracks.ts:43-64` ignores failed reference updates, then deletes the loser. Like bulk updates collide when the same user liked both copies; failed loser likes are then cascaded away. ProfileLike/ProfilePlay/TrackArtist are never transferred; PodcastEpisode.trackId becomes null; DeviceSync references remain stale. Variants/download tasks are deliberately deleted. Schema cascade evidence: schema.prisma:125-129, 261, 393, 607-609, 650-669.
- Fix retire this one-off in favor of the already-implemented transactional API merge helper; dry-run by default; transfer/coalesce every relation before deletion. The previously remediated API merge is not the same as this remaining CLI.

### P1 — Mobile workflow interpolates release notes into shell code
- `.github/workflows/release-mobile.yml:82-83` embeds workflow_dispatch notes directly inside a bash double-quoted command. Shell substitutions/quote escapes in notes execute with signing/deploy secrets available. This is an authorized-dispatch input surface, not a claimed anonymous PR attack.
- Fix assign notes through an env variable and use `--notes "$RELEASE_NOTES"`; pin known_hosts rather than unauthenticated ssh-keyscan (:67-70); use a protected release environment / least-privilege deploy account.

### P1 — Relay validates only initial hostname, follows arbitrary redirects
- `deploy/eu-relay/server.mjs:250-260` allowlists initial hostname, but `:164-167` uses redirect:follow with no hop validation, resolved-IP/private-address check, or allowed-port restriction. A compromised/redirecting allowlisted endpoint can reach private services on the EU host. Requires relay credential or ability to steer an API-mediated allowed request; no live exploit attempted.
- Fix use the existing safe-fetch guard semantics at every hop with DNS/IP verification, redirect cap and egress network restriction. Also bound resolver waiters (:95-108), query length (:241-245), stream counts/bytes and client-disconnect cancellation. Existing concurrency limits only bound active yt-dlp, not queued requests or proxy streams.

### P1 — DB-backed route suites are skipped in every CI job
- `ci.yml:59-60` npm test runs in quality without DATABASE_URL. migrations job runs only `test:integration` and http.test.ts (:199-202); API package.json:1 defines integration glob as `*.integration.test.ts` (only backup file). Therefore DB branches in secrets-at-rest, stream-cache, waveform-route, rooms-host, playlist-rules-routes, podcast-offline/playback, radio, media-routing-route, password-reset, catalog-live, comments-routes, metrics-detail and dashboard-streak never run in CI. Examples secrets-at-rest.test.ts:83-92; stream-cache.test.ts:24-30,53-56.
- Fix run the entire API test command with the isolated migrated DB, make any skip fail in that job, and keep the no-DB quality lane separately. Preflight currently checks TCP only (test-db-preflight.ts:39-51) and integration command omits it, so auth/query failures can still become green skips.

### P2 — CLI dry-run mutates artists
- `apps/api/scripts/split-artists.ts:83-85` calls artistIdFor regardless of --apply; :38-41 creates artists unconditionally. Default '[dry run]' writes live data. Fix gate creation or compute a plan using synthetic IDs without persistence, with a DB assertion that default mode changes no counts.

### P2 — Backup retention/media/destination mismatch
- `scripts/backup.sh:20` prefixes ROOT even when DEST is absolute; documented cron `docs/DEPLOYMENT-FA.md:144` writes under the checkout rather than /var/backups/jamio.
- `backup.sh:42` prunes `jamio-media-<stamp>.sql.gz`, but :29 created `.tar.gz`; media archives accumulate forever (checksum pruning is already fixed).
- Defaults back up apps/api/.media, not production's named-volume contents nor ./media imports nor karaoke volume; absent host media only prints skip (:28-31) while claiming whole-catalogue backup. Fix absolute-path handling, correct archive suffix, include explicit mounted-media roots/manifest and fail if required roots absent.
- `scripts/backup-db.sh:11-20` has pipefail, gzip validation and rotation already; do NOT report those as absent. Its SQL backup is same-disk gzip, not encrypted; JAMIO_BACKUP_KEY applies to separate API JSON backups, not shell pg_dump. Parent separately confirmed both SQL and encrypted JSON exist. Recommend offsite encrypted copies and restore drills, not 'add backups'.

### P2 — Explicit timestamp rollback is broken
- `scripts/rollback.sh:27-31,37`: TARGET is assigned in remote shell only when local argument is empty. Supplying the documented timestamp makes remote `$TARGET` unbound under set -u (safe equivalent shell probe confirmed). Fix set remote TARGET explicitly using positional arguments, validate stamp, then quote path.

### P2 — Baseline and drift protections overpromise
- `apps/api/scripts/migrate.ts:45-50` marks only first migration applied based solely on Track existence; later migrations e.g. 20261120130000_search_queries:2 and totp_and_reactions:2,6 are not idempotent. A history-less schema already containing them fails despite logged no-op claim. Fix introspected/version-specific baseline with parity validation and fixture coverage; never auto-resolve every migration blindly.
- `migrate.ts:79-82` skips parity-check errors, :92-94 fails on drift only via opt-in; compose migrate services do not set MIGRATE_FAIL_ON_DRIFT. Fail closed in production, preserving useful diagnostics without DSN values. Fresh-chain parity itself is clean per parent, not a current missing migration claim.

### P2 — Quarantine/prune promotes transient failures into irreversible deletion
- `quarantine-unplayable.ts:69-73,108-115,140` hides timeout/network after one retry and all 429/5xx except recognized Cloudflare. `prune-dead-streams.ts:24-30,49-50` then accepts ANY quarantine reason plus historical failed probe as hard-delete evidence. It never confirms permanent 404/410 now; cascades remove saves/history. Fix separate inconclusive vs terminal states, repeated observations over time, re-probe before deletion and snapshot/quarantine rather than hard-delete.

### P2 — Artwork repair overwrites healthy remote art
- `fill-missing-covers.ts:116-126,132-139` replaces **all** http covers/avatars with generated tiles, with no request establishing they are dead. backfill-missing-covers only selects null rows (:23), so this loses original provider pointers. Fix probe/mirror first and preserve original metadata; only tile confirmed missing art.

### P2 — Telegram long-poller bypasses hidden-track policy
- `apps/api/scripts/telegram-bot.ts:99-103,112-114,221-225` search/now/radar query tracks without hiddenFromPublic, unlike remediated inline API bot. Hidden metadata and links get broadcast to remembered chats (:228-229). Fix shared visibility predicate for the CLI as well and opt-in/out radar subscriptions (rememberChat currently tracks every received message, :175-180).

### P2 — False-green or permanently missing browser coverage
- live.spec.ts:32-48 skips a missing/broken stack even when E2E_LIVE=1 explicitly forced; require failure when forced or CI. CI readiness loop exists (:223-232), reducing but not eliminating this gap.
- hero.spec.ts:63-66 SW test skips unless E2E_PROD_BUILD=1. Default e2e job does not set it; migrations sets it but explicitly runs only live/auth-2fa (:239), so offline Range test never executes in CI. Include hero production test in production lane.
- catalog-admin.spec.ts:42,86 and features.spec.ts:24 are unconditional test.fixme; they SKIP (not expected-failure execution). Restore fixtures and fail unexpected skip count.
- auth-2fa.spec.ts:63-67 consumes current TOTP during confirm, :87 reuses current step for login; replay guard account.ts:255-261 rejects it until next 30-second step. Wait for next step deterministically rather than remove replay protection.
- routes.spec.ts:76 only requires <500, so top-level 404 passes as rendered. Assert 200 for known static routes and explicit expected not-found for missing dynamic resources. Live playlist test :150-154 still uses owner token and never proves anonymous sharing.

### P2 — Release integrity/atomicity gaps and duplicate publication
- release-mobile.mjs:119-120 checks only that **some** signer cert exists, not expected certificate identity; :93-95 trusts app.json rather than inspecting embedded APK version/package, especially dangerous --skip-build. Compare APK signer fingerprint/package/version against pinned expectations before upload.
- :146-185 overwrites stable APK names sequentially before metadata; mid-release users with old metadata can download new bytes and fail hash checks; partial failure mixes versions. Use versioned immutable filenames then atomically rename a metadata pointer; hash/size-check metadata on server too. CI workflow :96-117 and :122-144 publish twice, with armv7 versus arm32 filenames; remove duplicate and enforce tag/version match. Mobile/desktop release jobs do not depend on quality/DB/browser gates; v* release runs basic gates, not full CI. Reuse the full CI gate before signing/publishing.

### P2 — Operational docs/config drift
- docs/DEPLOYMENT-FA.md:191-196 uses quoted heredoc, making POSTGRES_PASSWORD literally command-substitution text (not generated), and 46/96 URL examples risk raw password interpolation. Generate before heredoc or use installer and URI-encode credentials.
- README.md:46-50 first quickstart lacks DB start and Prisma generate, unlike later :103-118 correct recipe. CONTRIBUTING.md:23 runs prisma generate without schema at root; schema lives apps/api/prisma. Consolidate tested snippets.
- docs/android-distribution.md:47 documents /app/version whereas release script contract is /app/release (:14-15); docs :42 `export JAMIO_RELEASE_STORE_*` is not valid wildcard export. AAB is described as built but release script only assembleRelease (:105) and uploads an already-existing AAB (:189-193). Fix recipe to bundleRelease + verify bundle or label optional stale artifacts explicitly.
- SECURITY.md:16-18 says remote audio is never streamed by server, contradicting proxy notes :29-30 and actual relay/audio cache. SECURITY.md:31 says CI fails secret usage but no secret-scanner job exists. Add explicit credential scanner and precise policies.
- FEATURES.md:46-49 / ARCHITECTURE.md:132-140 call YouTube/SoundCloud research-only, while checked-in relay and release remediation document deployed resolver integration. FEATURES.md:34-36 still describes expo-av as native source of truth despite Media3 dependency in android/app/build.gradle:205-210. Mark current vs historical assertions instead of accumulating contradictory 'shipped' claims.
- Caddy headers deploy/Caddyfile:13 and deploy/caddy/music.caddy:7 impose X-Frame-Options DENY globally, unlike web next.config.mjs:89-102 / vercel.json:9-18 which intentionally exclude embed; cross-origin embeds fail under Caddy. Make embed matcher allow framing and align CSP.
- remote compose API healthcheck :117 and Dockerfile:53 still use process health rather than readyz (prod compose :94 correctly uses readyz). Use readiness in all production recipes.
- .dockerignore:19-21 excludes only exact .env; backups/*.tgz, .env.local/.env.production, signing keystores, .media and ./media are not universally excluded, while API Dockerfile:45 copies whole build context. Add deny patterns / allowlisted runtime build inputs. No claim that credential files actually were included; they were not read.

## SUGGESTIONS (checked against existing code/roadmaps)

1. **P1, M — Recovery qualification, not another backup button:** scheduled JSON backups, SQL cron, checksums, rotation and encryption capability already exist. Add CI fresh restore + failure rollback rehearsal with credits/profiles/2FA, offsite encrypted export, volume manifest, documented key recovery and RPO/RTO. Existing DB tests miss the actual restore path.
2. **P1, M — Immutable release/deploy pipeline:** build once, tag by commit/image digest, archive verified source/manifests, smoke readiness then switch; retain known-good images. Protected signing job should pin SSH host identity and certificate fingerprint; versioned APK URLs remove CDN races.
3. **P2, M — Maintenance command framework:** share the transactional API merge/create/visibility helpers, explicit --apply, resumable cursors, bounded batches, per-row failed counters and nonzero exit on partial failure. backfill-search-fold.ts:37 and verify-streams.ts:49-58 swallow writes; import-audius.ts:174-177 deletes playlist before swallowed create; enrich-artists.ts:78-79 falls back to title-only match and can misattribute audio. Add fixture-level tests to authored scripts (vendor unslop is separate).
4. **P2, S — Schema/index cleanup:** Room.updatedAt has no index (schema.prisma:272-286) despite prune; PodcastEpisode.trackId / Scrobble.trackId / RoomQueueItem.trackId lack child-side indexes for track deletion/merge; use EXPLAIN before adding on large instances. Partial uniqueness for PodcastEpisode/DownloadTask duplicates existing full unique nonnull guarantees (20261123000000:75-79 vs schema.prisma:404,440); remove redundant indexes after measurement. Introduce normalized identity only with explicit version/remix semantics, not a blind unique lower(title).
5. **P2, M — Hermetic configuration/contract gates:** existing CI already runs lint/design/tone/token/status/parity/cargo/mobile debug/Docker, so do not suggest adding those as absent. Add entire API DB lane, production SW browser lane, generated API-types freshness, deploy-archive build, shell behavior fixtures, secret scanner and compose env-forward parity. Missing envs still include documented operational tuning/crawler cookies in prod/remote recipes; use an allowlisted env manifest rather than blanket env_file secrets.
6. **P2, S/M — Reliable operations UX:** backup age/last successful offsite copy/last restore test, real relay health rather than static Caddy /health (deploy/eu-relay/Caddyfile:11-14), queue length/rejections, scheduler partial failures and media-volume disk pressure. These extend existing metrics/source-health dashboards rather than duplicate them.

## Parent-provided verification (not executed by this reviewer)
- Fresh isolated API DB: all 32 migrations applied; Prisma parity clean; API 682 passed, no skips.
- Root no-DB tests: 913 total, 839 passed, 74 skipped; do not equate that with full DB coverage.
- Root lint/design/classes/tokens/tone passed; mobile typecheck and cargo check passed.
- Root typecheck/build fail at apps/web/app/admin/config/page.tsx:665 nullable status; parent owns diagnosis. STATUS generated in scratch differs (1425 vs checked-in 1085 i18n keys) and would fail existing CI freshness gate. Latest main CI green is not proof of current uncommitted tree.
- Parent live read-only observations: 32 production migrations, daily same-disk gzip SQL cron plus separate encrypted JSON snapshots, main/EU SSH root/password enabled. This reviewer did not access hosts.

## Local safe checks
- `bash -n` passed for all six authored scripts/*.sh; syntax pass does not validate restore/deploy semantics.
- Read-only dependency-order parser found TrackArtist → Track inversion in BACKUP_TABLES.
- Synthetic shell snippets (no ssh/docker) reproduced unhealthy-count false zero and explicit-target unbound variable.
- All authored apps/api/scripts, root scripts (outside vendored unslop), migrations, schema, deploy files, workflows and root e2e were fully read. Some large context docs were sampled, vendor detector internals were not audited; ledger below is authoritative.

## Coverage ledger
Status means source text reviewed, not executed. Supplementary backend files are narrow cross-boundary checks, not a backend audit. Binary docs assets were listed only, not inspected (not relevant to this partition). No credentials, actual .env files, مخزن رمز محرمانهٔ بیرون از مخزن or blocked AGENTS were read. No live security test, restore, deploy, signing, Docker build, E2E or DB mutation was attempted here.

| File | Coverage |
|---|---|
| `.dockerignore` | fully read |
| `.github/workflows/ci.yml` | fully read |
| `.github/workflows/release-desktop.yml` | fully read |
| `.github/workflows/release-mobile.yml` | fully read |
| `.github/workflows/release.yml` | fully read |
| `AUDIT_REPORT.md` | fully read |
| `README.md` | fully read |
| `RELEASE_PLAN.md` | fully read |
| `SECURITY.md` | fully read |
| `apps/api/Dockerfile` | fully read |
| `apps/api/package.json` | fully read |
| `apps/api/prisma/migrations/20261028000000_init/migration.sql` | fully read |
| `apps/api/prisma/migrations/20261101000000_hardening/migration.sql` | fully read |
| `apps/api/prisma/migrations/20261103000000_social/migration.sql` | fully read |
| `apps/api/prisma/migrations/20261109000000_session_expiry_index/migration.sql` | fully read |
| `apps/api/prisma/migrations/20261116225816_phase4_scrobble_gain/migration.sql` | fully read |
| `apps/api/prisma/migrations/20261117081158_phase5_waveform/migration.sql` | fully read |
| `apps/api/prisma/migrations/20261117110955_phase6_comments_rules/migration.sql` | fully read |
| `apps/api/prisma/migrations/20261117111412_phase6_rule_owner/migration.sql` | fully read |
| `apps/api/prisma/migrations/20261117121033_phase7_telegram_link/migration.sql` | fully read |
| `apps/api/prisma/migrations/20261118120000_telegram_link_token/migration.sql` | fully read |
| `apps/api/prisma/migrations/20261120130000_search_queries/migration.sql` | fully read |
| `apps/api/prisma/migrations/20261120140000_totp_and_reactions/migration.sql` | fully read |
| `apps/api/prisma/migrations/20261121010000_approvals/migration.sql` | fully read |
| `apps/api/prisma/migrations/20261121020000_track_genre/migration.sql` | fully read |
| `apps/api/prisma/migrations/20261121030000_podcast_and_isrc/migration.sql` | fully read |
| `apps/api/prisma/migrations/20261121040000_release_year_subscriptions/migration.sql` | fully read |
| `apps/api/prisma/migrations/20261123000000_audit_schema_fixes/migration.sql` | fully read |
| `apps/api/prisma/migrations/20261125000000_artist_portal_track_numbers/migration.sql` | fully read |
| `apps/api/prisma/migrations/20261129000000_user_identity_and_artist_indexes/migration.sql` | fully read |
| `apps/api/prisma/migrations/20261130000000_stream_resolution_cache/migration.sql` | fully read |
| `apps/api/prisma/migrations/20261130120000_track_last_probed_at/migration.sql` | fully read |
| `apps/api/prisma/migrations/20261201000049_podcast_stream_verified/migration.sql` | fully read |
| `apps/api/prisma/migrations/20261201130000_track_artists/migration.sql` | fully read |
| `apps/api/prisma/migrations/20261201140000_track_quarantine/migration.sql` | fully read |
| `apps/api/prisma/migrations/20261201150000_track_search_fold/migration.sql` | fully read |
| `apps/api/prisma/migrations/20261201170000_track_search_fold_trgm/migration.sql` | fully read |
| `apps/api/prisma/migrations/20261204031124_password_reset_token/migration.sql` | fully read |
| `apps/api/prisma/migrations/20261210220000_backfill_cursors/migration.sql` | fully read |
| `apps/api/prisma/migrations/20261214030000_backfill_cursors_per_pass/migration.sql` | fully read |
| `apps/api/prisma/migrations/20261214041500_ingest_job_heartbeat/migration.sql` | fully read |
| `apps/api/prisma/migrations/20261217000000_user_github_id/migration.sql` | fully read |
| `apps/api/prisma/migrations/20261217010000_path_yt_search_stream/migration.sql` | fully read |
| `apps/api/prisma/migrations/migration_lock.toml` | fully read |
| `apps/api/prisma/schema.prisma` | fully read |
| `apps/api/scripts/backfill-albums.ts` | fully read |
| `apps/api/scripts/backfill-archive.ts` | fully read |
| `apps/api/scripts/backfill-missing-covers.ts` | fully read |
| `apps/api/scripts/backfill-profiles.ts` | fully read |
| `apps/api/scripts/backfill-search-fold.ts` | fully read |
| `apps/api/scripts/backfill-search-text.ts` | fully read |
| `apps/api/scripts/dbg-search.ts` | fully read |
| `apps/api/scripts/dedupe-tracks.ts` | fully read |
| `apps/api/scripts/enrich-artists.ts` | fully read |
| `apps/api/scripts/fill-missing-covers.ts` | fully read |
| `apps/api/scripts/fix-album-tracks.ts` | fully read |
| `apps/api/scripts/import-albums.ts` | fully read |
| `apps/api/scripts/import-audius.ts` | fully read |
| `apps/api/scripts/import-radiojavan.ts` | fully read |
| `apps/api/scripts/merge-db.ts` | fully read |
| `apps/api/scripts/migrate.ts` | fully read |
| `apps/api/scripts/mirror-covers.ts` | fully read |
| `apps/api/scripts/prune-dead-streams.ts` | fully read |
| `apps/api/scripts/quarantine-unplayable.ts` | fully read |
| `apps/api/scripts/restore-backup.ts` | fully read |
| `apps/api/scripts/seal-secrets.ts` | fully read |
| `apps/api/scripts/seed.ts` | fully read |
| `apps/api/scripts/smoke-live.ts` | fully read |
| `apps/api/scripts/split-artists.ts` | fully read |
| `apps/api/scripts/telegram-bot.ts` | fully read |
| `apps/api/scripts/tg-verify.ts` | fully read |
| `apps/api/scripts/verify-streams.ts` | fully read |
| `apps/api/scripts/ws-sanity.ts` | fully read |
| `apps/api/scripts/ws-test.ts` | fully read |
| `apps/api/src/account.ts` | sampled: 235-266 and replay matches |
| `apps/api/src/backup.integration.test.ts` | fully read |
| `apps/api/src/backup.ts` | sampled: 35-104, 215-244, 488-582 and restore keyword matches |
| `apps/api/src/dashboard-streak.test.ts` | sampled: lines 1-150 |
| `apps/api/src/http.test.ts` | sampled: lines 1-150 |
| `apps/api/src/rooms.ts` | sampled: prune lines 1-50 |
| `apps/api/src/secrets-at-rest.test.ts` | fully read |
| `apps/api/src/stream-cache.test.ts` | sampled: lines 1-150 |
| `apps/api/src/telegram.ts` | sampled: visibility keyword matches only |
| `apps/api/src/test-db-preflight.ts` | fully read |
| `apps/api/src/totp.ts` | sampled: lines 1-150 |
| `apps/mobile/android/app/build.gradle` | fully read |
| `apps/mobile/app.json` | fully read |
| `apps/web/Dockerfile` | fully read |
| `apps/web/next.config.mjs` | fully read |
| `deploy/Caddyfile` | fully read |
| `deploy/caddy/music.caddy` | fully read |
| `deploy/eu-relay/Caddyfile` | fully read |
| `deploy/eu-relay/server.mjs` | fully read |
| `docker-compose.prod.yml` | fully read |
| `docker-compose.remote.yml` | fully read |
| `docker-compose.yml` | fully read |
| `docs/ADMIN-REDESIGN-2026-12-11.md` | unread: context doc/asset, inventoried only |
| `docs/ADMIN.md` | fully read |
| `docs/API-VERSIONING.md` | unread: context doc/asset, inventoried only |
| `docs/ARCHITECTURE.md` | fully read |
| `docs/AUDIT-2026-12-10.md` | unread: context doc/asset, inventoried only |
| `docs/AUDIT-2026-12-11-NIGHT.md` | unread: context doc/asset, inventoried only |
| `docs/AUDIT-2026-12-17-FULL.md` | sampled: 1-210, 285-409 plus infra keyword matches |
| `docs/AUDIT-2026-12-17-REMEDIATION.md` | sampled: 1-83 and 84-116; large combined output partially truncated |
| `docs/CONTRIBUTING.md` | fully read |
| `docs/CRAWLER-OVERNIGHT-2026-12-12.md` | unread: context doc/asset, inventoried only |
| `docs/DEPLOYMENT-FA.md` | fully read |
| `docs/FEATURES.md` | fully read |
| `docs/FINAL-RELEASE-AUDIT.md` | sampled: operational/security keyword matches only (combined full read output truncated) |
| `docs/FINAL-RELEASE-PREPARATION.md` | sampled: operational/security headings and matching paragraphs (plus earlier read portions) |
| `docs/FREE_STREAMING_AND_DOWNLOAD_API_ENCYCLOPEDIA.md` | unread: context doc/asset, inventoried only |
| `docs/HANDOFF-PLAYBACK.md` | unread: context doc/asset, inventoried only |
| `docs/IDEAS-BACKLOG.md` | fully read |
| `docs/PERSIAN-UI-RULES.md` | unread: context doc/asset, inventoried only |
| `docs/PLATFORM-ROADMAP.md` | fully read |
| `docs/PLAYBACK-SERVICE-PLAN.md` | unread: context doc/asset, inventoried only |
| `docs/REBRAND-KANZHE-2026-12-12.md` | unread: context doc/asset, inventoried only |
| `docs/REDESIGN-CSS-GAP-REPORT.md` | unread: context doc/asset, inventoried only |
| `docs/REDESIGN-PHASE0-1.md` | unread: context doc/asset, inventoried only |
| `docs/REDESIGN-PHASE2-UX-ARCHITECTURE.md` | unread: context doc/asset, inventoried only |
| `docs/REDESIGN-PHASE3-DESIGN-SYSTEM.md` | unread: context doc/asset, inventoried only |
| `docs/REDESIGN-PHASE4-IMPLEMENTATION.md` | unread: context doc/asset, inventoried only |
| `docs/REDESIGN-PHASE5-AGENT-CONTEXT.md` | unread: context doc/asset, inventoried only |
| `docs/REDESIGN-PHASE5-IMPLEMENTATION.md` | unread: context doc/asset, inventoried only |
| `docs/REDESIGN-PHASE5.1-AGENT-CONTEXT.md` | unread: context doc/asset, inventoried only |
| `docs/REDESIGN-PHASE5.1-IMPLEMENTATION.md` | unread: context doc/asset, inventoried only |
| `docs/REDESIGN-PHASE6-IMPLEMENTATION.md` | unread: context doc/asset, inventoried only |
| `docs/REDESIGN-PHASE6-MOBILE-CONTEXT.md` | unread: context doc/asset, inventoried only |
| `docs/REDESIGN-PHASE6B-IMPLEMENTATION.md` | unread: context doc/asset, inventoried only |
| `docs/REDESIGN-PHASE6B-MOBILE-CONTEXT.md` | unread: context doc/asset, inventoried only |
| `docs/REDESIGN-PHASE7-IMPLEMENTATION.md` | unread: context doc/asset, inventoried only |
| `docs/REDESIGN-PHASE7.1-IMPLEMENTATION.md` | unread: context doc/asset, inventoried only |
| `docs/REDESIGN-PHASE7.1-WEB-CONTEXT.md` | unread: context doc/asset, inventoried only |
| `docs/REDESIGN-PHASE8-CONTEXT.md` | unread: context doc/asset, inventoried only |
| `docs/REDESIGN-PHASE8-IMPLEMENTATION.md` | unread: context doc/asset, inventoried only |
| `docs/REDESIGN-PHASE9-FINAL-QA.md` | unread: context doc/asset, inventoried only |
| `docs/ROADMAP.md` | fully read |
| `docs/SOURCE-EXTRACTION-PLAYBOOK.md` | unread: context doc/asset, inventoried only |
| `docs/STATUS.md` | sampled: summary lines 1-38 only |
| `docs/UI-QA-2026-12-17.md` | unread: context doc/asset, inventoried only |
| `docs/UI-UX.md` | unread: context doc/asset, inventoried only |
| `docs/admin-shots/admin_backups.png` | unread: context doc/asset, inventoried only |
| `docs/admin-shots/admin_final.png` | unread: context doc/asset, inventoried only |
| `docs/admin-shots/admin_final_mobile.png` | unread: context doc/asset, inventoried only |
| `docs/admin-shots/admin_final_users.png` | unread: context doc/asset, inventoried only |
| `docs/admin-shots/kanzhe-app-info.jpg` | unread: context doc/asset, inventoried only |
| `docs/admin-shots/kanzhe-home-aurora.png` | unread: context doc/asset, inventoried only |
| `docs/admin-shots/kanzhe-home.png` | unread: context doc/asset, inventoried only |
| `docs/admin-shots/kanzhe-launcher.jpg` | unread: context doc/asset, inventoried only |
| `docs/admin-shots/kanzhe-splash.jpg` | unread: context doc/asset, inventoried only |
| `docs/android-distribution.md` | fully read |
| `docs/brand-lockup.png` | unread: context doc/asset, inventoried only |
| `docs/brand/README.md` | unread: context doc/asset, inventoried only |
| `docs/brand/adaptive-foreground.png` | unread: context doc/asset, inventoried only |
| `docs/brand/apple-touch-icon.png` | unread: context doc/asset, inventoried only |
| `docs/brand/icon-1024.png` | unread: context doc/asset, inventoried only |
| `docs/brand/icon-192.png` | unread: context doc/asset, inventoried only |
| `docs/brand/icon-512.png` | unread: context doc/asset, inventoried only |
| `docs/brand/icon-small-24.png` | unread: context doc/asset, inventoried only |
| `docs/brand/icon-small-32.png` | unread: context doc/asset, inventoried only |
| `docs/brand/icon-small-48.png` | unread: context doc/asset, inventoried only |
| `docs/brand/icon.svg` | unread: context doc/asset, inventoried only |
| `docs/brand/kanzhe-d.png` | unread: context doc/asset, inventoried only |
| `docs/brand/kanzhe-final.png` | unread: context doc/asset, inventoried only |
| `docs/brand/kanzhe-marks.png` | unread: context doc/asset, inventoried only |
| `docs/brand/kanzhe-preview.png` | unread: context doc/asset, inventoried only |
| `docs/brand/kanzhe-refine.png` | unread: context doc/asset, inventoried only |
| `docs/brand/lockup.png` | unread: context doc/asset, inventoried only |
| `docs/brand/mark-preview.png` | unread: context doc/asset, inventoried only |
| `docs/brand/marks.png` | unread: context doc/asset, inventoried only |
| `docs/brand/wave-32.png` | unread: context doc/asset, inventoried only |
| `docs/brand/wave-420.png` | unread: context doc/asset, inventoried only |
| `docs/brand/wave-64.png` | unread: context doc/asset, inventoried only |
| `docs/design-proposal.html` | unread: context doc/asset, inventoried only |
| `docs/ui-qa-2026-12-17/app-explore.png` | unread: context doc/asset, inventoried only |
| `docs/ui-qa-2026-12-17/app-home.png` | unread: context doc/asset, inventoried only |
| `docs/ui-qa-2026-12-17/app-library.png` | unread: context doc/asset, inventoried only |
| `docs/ui-qa-2026-12-17/app-roomprofile.png` | unread: context doc/asset, inventoried only |
| `docs/ui-qa-2026-12-17/desk-archive.png` | unread: context doc/asset, inventoried only |
| `docs/ui-qa-2026-12-17/desk-home-EN.png` | unread: context doc/asset, inventoried only |
| `docs/ui-qa-2026-12-17/desk-home.png` | unread: context doc/asset, inventoried only |
| `docs/ui-qa-2026-12-17/desk-karaoke.png` | unread: context doc/asset, inventoried only |
| `docs/ui-qa-2026-12-17/desk-profile.png` | unread: context doc/asset, inventoried only |
| `docs/ui-qa-2026-12-17/desk-radio.png` | unread: context doc/asset, inventoried only |
| `docs/ui-qa-2026-12-17/desk-track_eb74941d-91e3-482b-bde6-df9937e52033.png` | unread: context doc/asset, inventoried only |
| `docs/ui-qa-2026-12-17/desk-wrapped.png` | unread: context doc/asset, inventoried only |
| `docs/ui-qa-2026-12-17/int-login-dialog.png` | unread: context doc/asset, inventoried only |
| `docs/ui-qa-2026-12-17/mob-home-fixed.png` | unread: context doc/asset, inventoried only |
| `e2e/auth-2fa.spec.ts` | fully read |
| `e2e/catalog-admin.spec.ts` | fully read |
| `e2e/features.spec.ts` | fully read |
| `e2e/helpers.ts` | fully read |
| `e2e/hero.spec.ts` | fully read |
| `e2e/hydration.spec.ts` | fully read |
| `e2e/live.spec.ts` | fully read |
| `e2e/routes.spec.ts` | fully read |
| `e2e/smoke.spec.ts` | fully read |
| `eslint.config.mjs` | fully read |
| `package.json` | fully read |
| `packages/design-tokens/package.json` | fully read |
| `packages/ui/package.json` | fully read |
| `playwright.config.ts` | fully read |
| `scripts/backup-db.sh` | fully read |
| `scripts/backup.sh` | fully read |
| `scripts/brand-icons.cjs` | fully read |
| `scripts/brand-marks.cjs` | fully read |
| `scripts/check-classes.mjs` | fully read |
| `scripts/deploy-prod.ps1` | fully read |
| `scripts/deploy.sh` | fully read |
| `scripts/e2e-playback.sh` | fully read |
| `scripts/generate-api-types.mjs` | fully read |
| `scripts/install.sh` | fully read |
| `scripts/kanzhe-android-icons.cjs` | fully read |
| `scripts/kanzhe-brand.cjs` | fully read |
| `scripts/kanzhe-d.cjs` | fully read |
| `scripts/kanzhe-final.cjs` | fully read |
| `scripts/kanzhe-marks.cjs` | fully read |
| `scripts/kanzhe-refine.cjs` | fully read |
| `scripts/kanzhe-splash.cjs` | fully read |
| `scripts/load-check.mjs` | fully read |
| `scripts/release-mobile.mjs` | fully read |
| `scripts/rollback.sh` | fully read |
| `scripts/status.mjs` | fully read |
| `scripts/tokens-check.mjs` | fully read |
| `scripts/tone-audit.mjs` | fully read |
| `scripts/unslop-audit.mjs` | fully read |
| `scripts/unslop/CREDITS.md` | fully read |
| `scripts/unslop/LICENSE` | fully read |
| `scripts/unslop/LICENSE-RULES.md` | fully read |
| `scripts/unslop/canon-route.mjs` | unread: vendored detector/internal code, inventoried only |
| `scripts/unslop/canon-routed.mjs` | unread: vendored detector/internal code, inventoried only |
| `scripts/unslop/canon-server.mjs` | unread: vendored detector/internal code, inventoried only |
| `scripts/unslop/detect.mjs` | unread: vendored detector/internal code, inventoried only |
| `scripts/unslop/lib/canon-audit.mjs` | unread: vendored detector/internal code, inventoried only |
| `scripts/unslop/lib/canon-mcp-core.mjs` | unread: vendored detector/internal code, inventoried only |
| `scripts/unslop/lib/canon-mcp.mjs` | unread: vendored detector/internal code, inventoried only |
| `scripts/unslop/lib/canon-routed-core.mjs` | unread: vendored detector/internal code, inventoried only |
| `scripts/unslop/lib/canon-routed.mjs` | unread: vendored detector/internal code, inventoried only |
| `scripts/unslop/lib/canon.mjs` | unread: vendored detector/internal code, inventoried only |
| `scripts/unslop/lib/css.mjs` | unread: vendored detector/internal code, inventoried only |
| `scripts/unslop/lib/detector-version.mjs` | unread: vendored detector/internal code, inventoried only |
| `scripts/unslop/lib/heuristics.mjs` | unread: vendored detector/internal code, inventoried only |
| `scripts/unslop/lib/project-context.mjs` | unread: vendored detector/internal code, inventoried only |
| `scripts/unslop/lib/reporter.mjs` | unread: vendored detector/internal code, inventoried only |
| `scripts/unslop/lib/scan.mjs` | unread: vendored detector/internal code, inventoried only |
| `scripts/unslop/lib/sha256.mjs` | unread: vendored detector/internal code, inventoried only |
| `scripts/unslop/lib/verdict.mjs` | unread: vendored detector/internal code, inventoried only |
| `scripts/unslop/lib/walker.mjs` | unread: vendored detector/internal code, inventoried only |
| `scripts/unslop/rules/b.mjs` | unread: vendored detector/internal code, inventoried only |
| `scripts/unslop/rules/c.mjs` | unread: vendored detector/internal code, inventoried only |
| `scripts/unslop/rules/d.mjs` | unread: vendored detector/internal code, inventoried only |
| `scripts/unslop/rules/ds.mjs` | unread: vendored detector/internal code, inventoried only |
| `scripts/unslop/rules/e.mjs` | unread: vendored detector/internal code, inventoried only |
| `scripts/unslop/rules/f.mjs` | unread: vendored detector/internal code, inventoried only |
| `scripts/unslop/rules/g.mjs` | unread: vendored detector/internal code, inventoried only |
| `scripts/unslop/rules/h.mjs` | unread: vendored detector/internal code, inventoried only |
| `scripts/unslop/rules/i.mjs` | unread: vendored detector/internal code, inventoried only |
| `scripts/unslop/rules/index.mjs` | unread: vendored detector/internal code, inventoried only |
| `scripts/unslop/rules/j.mjs` | unread: vendored detector/internal code, inventoried only |
| `turbo.json` | fully read |
| `vercel.json` | fully read |
