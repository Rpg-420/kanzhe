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
docker compose up -d        # postgres (plus api + web if you omit -d targets)
npm run dev:api             # api on :4001
npm run dev:web             # web on :3100
npm run typecheck && npm test
```
