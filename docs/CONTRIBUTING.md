# Contributing

<div dir="rtl">

ثبتنام ساده است: تکتک کامیتها باید سبک باشند؛ هر فیچر تست خودش را دارد؛ هیچ عدد ساختگی در UI مجاز نیست؛ و استریم فقط پس از پروب زنده ذخیره میشود.

</div>

1. Fork → feature branch (`feat/...`) → PR. Conventional Commits (`feat:`, `fix:`, `docs:`).
2. Every feature ships with its own test (assert equality — correctness of
   normalizers, not just row existence). Tests must SKIP (not fail) when the DB
   is absent.
3. No secrets ever in the repo — `.env.example` with placeholders only.
4. Every UI number must trace to a real table ("measured, not invented").
5. Playback URLs enter the DB only after a live probe (HTTP 200/206).
6. Bilingual docs (fa/en) — Persian is the primary language, keep RTL layouts
   in mind for every new component.

## Dev quick-start

```bash
npm install
npx prisma generate              # the API imports @prisma/client; nothing generates it for you
docker compose up -d postgres    # Postgres only (host :5438). Plain `docker compose up -d`
                                 # starts api+web too and then collides with the two
                                 # `npm run dev:*` commands below on :4001 / :3100.
cp apps/api/.env.example apps/api/.env
(cd apps/api && npx prisma migrate deploy)
npm run dev:api                  # api on :4001
npm run dev:web                  # web on :3100
npm run typecheck && npm test
```

Mobile and desktop are separate shells and are not part of the commands above:

```bash
npx tsc --noEmit -p apps/mobile/tsconfig.json   # the Expo app's only typecheck
cd apps/desktop && npm run tauri:dev            # needs Rust + the Tauri CLI (see its README)
```

## Keeping docs/STATUS.md honest

`docs/STATUS.md` is generated, never written by hand. After you change anything it
counts — an API route, an environment variable, an i18n key, a migration, a test
file — run:

```bash
npm run status      # node scripts/status.mjs
```

and include the refreshed file in the same PR. The generator reads the repo
itself (workspaces, `*.test.ts` files, `app.<method>('<path>'` declarations,
`prisma/migrations/*/migration.sql`, `.env.example` + `process.env` references,
and the `fa`/`en` catalogs in `packages/core/src/messages.ts`), so a stale
`STATUS.md` shows up as a diff instead of silent drift. It is idempotent — two
runs in a row must produce byte-identical output apart from the date line.
