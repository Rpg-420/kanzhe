# Roadmap

> Bootstrap written 2026-10-15. Phases are small on purpose — each ends with
> something usable and a green CI.

## Phase 0 — Bootstrap (this repo today)

- [x] Repo, docs, license decision, backlog
- [ ] Monorepo skeleton (turbo + apps/web + apps/api + packages/core) with a
      health endpoint & CI (typecheck, lint, test)
- [ ] Docker compose (postgres + api + web)

## Phase 1 — v1 MVP (playable end-to-end)

- [ ] Auth (email+password → sessions), Users
- [ ] Track/Artist/Album + import local folder (scan MP3 tags, cover, duration)
- [ ] Player (web): gapless, queue, shuffle/repeat, MediaSession, mini-player
- [ ] Playlists (create/order/share), Likes, Recently played
- [ ] Persian-first search (skeleton matching)
- [ ] PWA installable + pin-to-offline
- [ ] First source plugins (port from Jamio): RadioJavan play-pattern, Nex1,
      Mifa, TehranMusic, ir-music — each with run-ledger + health panel
- [ ] Admin dashboard (sources health, users, honest analytics)

## Phase 2 — Multi-device

- [ ] `packages/core` PlayerEngine finalized; Expo mobile app (parity player)
- [ ] DeviceSync (queue handoff, resume cross-device)
- [ ] Desktop (Tauri shell) + downloads/quality selector
- [ ] Lyrics: LRC pipeline + synced full-screen player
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
