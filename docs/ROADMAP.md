# Roadmap

> Bootstrap written 2026-10-15. Phases are small on purpose — each ends with
> something usable and a green CI.

## Phase 0 — Bootstrap (this repo today)

- [x] Repo, docs, license decision, backlog
- [ ] Monorepo skeleton (turbo + apps/web + apps/api + packages/core) with a
      health endpoint & CI (typecheck, lint, test)
- [ ] Docker compose (postgres + api + web)

## Phase 1 — v1 MVP (playable end-to-end) ✅ CORE DONE (2026-10-15)

- [x] Auth (email+password → sessions), Users
- [x] Track/Artist + import local MP3 folder (filename convention; ID3 tags next)
- [x] Player (web): play/pause/prev/next/seek (gapless+shuffle+repeat in v2)
- [x] Playlists (create/add), Likes, Recently played
- [x] Persian search (contains; skeleton matching next)
- [x] PWA manifest + service worker (pin-to-offline next)
- [x] Source plugins via sourcer/: RadioJavan ✅ (6/6 live), TehranMusic,
      Nex1Music (12/15 live), Mifa, ir-music — each with run-ledger + admin panel
- [x] Admin dashboard: sources health + run-now + users + import-* + ledger
      (stats/analytics next)

## Phase 2 — Multi-device

- [ ] `packages/core` PlayerEngine finalized; Expo mobile app (parity player)
- [ ] DeviceSync (queue handoff, resume cross-device)
- [scaffold] Mobile skeleton committed (apps/mobile — `npm run setup` once); Desktop (Tauri shell) + downloads/quality selector
- [x] Lyrics v1: LRCLIB fetch + cached + player pane (full-screen synced next)
- [ ] Chart ingestion: Deezer discovery → DownloadTask pipeline; iTunes podcasts

## Phase 3 — Community & polish

- [ ] Listen Together rooms
- [ ] Plugin marketplace/registry for sources
- [ ] Public API + docs site; Telegram bot
- [ ] GitHub publication: CONTRIBUTING, CODE OF CONDUCT, issue templates,
      security policy, release automation (changed-version tagging)
- [ ] i18n hardening + a11y audit (WCAG 2.1 AA)

## Locked decisions (owner, 2026-10-15)

- Brand: **Jamio Music / جامیو موزیک**
- License: **AGPL-3.0**
- Default locale: **fa-IR, RTL-first** (English secondary)
- Design system: see docs/UI-UX.md (Vazirmatn/Estedad, FarsiUI kit, unslop gate, lahne-man tone rules)
- Full admin + automation surface is v1, not an afterthought (see docs/ADMIN.md)
