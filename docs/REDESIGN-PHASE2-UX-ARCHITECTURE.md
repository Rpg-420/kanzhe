# Kanzhe Radio — Phase 2: UX Strategy & Information Architecture

**Date:** 2026-12-05
**Status:** Design/specification only. **No source, CSS, component, dependency, schema, API, or deploy changes were made in this phase.**
**Baseline:** `docs/REDESIGN-PHASE0-1.md` (Phase 0/1 audit). Verified gates at time of baseline: lint exit 0, test 856/856, build exit 0, typecheck exit 0.

---

## 1. UX Strategy

### 1.1 Product thesis
Kanzhe is a **Persian-first, self-hostable, multi-device music platform** with an unusually deep feature set (streaming, karaoke with recording, shared listening rooms, 24/7 radio, AI mix, offline pinning, podcasts, wrapped, Last.fm/Telegram). The current problem is not missing capability — it is **navigation overload and duplicated calls to action** that bury that capability.

### 1.2 Three strategy pillars
1. **Listening first.** Every surface must get a user to *playing audio* in the fewest steps. Navigation and settings are secondary.
2. **One home for each job.** Each primary nav item owns exactly one job (Discover, Archive, Library, Live, You). No duplicated CTAs across shells.
3. **Progressive disclosure.** Deep/rare features (TV mode, sleep timer, pitch, crawlers, webhooks) live behind a "More"/settings layer, never in the primary bar.

### 1.3 Anti-goals
- Not a Spotify clone; keep Kanzhe's Persian identity and karaoke/room differentiators.
- No dashboard-style admin aesthetics on user surfaces.
- No removing working features for visual tidiness.

---

## 2. Information Architecture

### 2.1 Web (public user)
```
Top bar (persistent, one row)
├─ Brand (→ home)
├─ Primary nav: Discover · Archive · Albums · Podcasts · Karaoke · Radio
├─ Search (Ctrl+K)
└─ Actions: Theme · Language · User menu (Profile / Logout) / Login-Register

Left rail (contextual, on content pages)
└─ Secondary: Rooms · Wrapped · Feed · Playlists · Liked · History · (Manage, if staff)

Main content (max-width constrained, centred)
└─ Route content

Persistent player dock (bottom)
└─ Now-playing, transport, seek, queue, lyrics, volume
```

### 2.2 Android / iOS Mobile
```
Bottom tab bar (5 tabs — already implemented)
├─ Home (discover + hero + rails)
├─ Explore
├─ Library
├─ Podcasts
└─ Social (profile / rooms)
+ persistent mini-player above the tab bar
+ full-screen Now-Playing modal
+ Settings modal (theme, language, account, downloads)
```

### 2.3 PWA
Identical to Web, plus installability, offline pinning, SW cache groups (`jm-shell`, `jm-media`, `jm-api-vN`).

### 2.4 Desktop (Tauri)
Web layout inside the shell + native menubar/tray transport (already implemented). Sidebar visible by default (more horizontal room).

### 2.5 Administration (separate area, staff-only)
`/admin` is its own section with its own left nav (21 routes: analytics, approvals, artists, audit, backups, branding, comments, config, downloads, duplicates, jobs, keys, metrics, podcasts, rooms, rules, sources, tracks, users, webhooks). It must **not** mix into the public primary nav.

---

## 3. Navigation Redesign (solving the 15-item problem)

### Current problem
The home view renders ~15 nav entries across grouped lists; in a top-bar layout they wrap to two rows, and the same actions (Radio, Smart Mix, Shuffle) also appear in the hero — duplicated navigation and duplicated CTAs.

### Proposal
| Layer | Contents | Rules |
|---|---|---|
| **Primary (top bar / bottom tabs)** | Discover(home) · Archive · Albums · Podcasts · Karaoke · Radio · Library | Max 7 entries. One row. Never wraps. |
| **"More" menu** | Rooms · Wrapped · Feed · Car mode · Profile | Overflow only; dropdown on web, sheet on mobile. |
| **Manage (staff only)** | Admin · Crawlers | Behind role check, in user menu — never in public primary nav. |
| **Settings** | Theme · Language · Account · Integrations | One settings entry; theme/language are NOT primary nav. |
| **Contextual rail** | On content pages: related albums, artist links, queue | Page-specific. |
| **Player dock** | Now-playing + transport + queue | Persistent, bottom. |

### Rules
- **Home** is the brand/logo target, not a nav item that competes with content.
- **Theme and language move into a settings menu** (they currently add a row of colour swatches to the nav).
- **Staff links move into the user menu**, not the public bar.
- Mobile bottom tabs stay at 5 (already correct); no feature gets its own tab.

---

## 4. Homepage Hierarchy (responsibility per section)

| Section | Single responsibility | Removed duplication |
|---|---|---|
| Hero | One featured item + primary Play | No repeated Radio/Smart-Mix/Shuffle buttons (they live in nav/player) |
| Quick filter pills | Switch the home feed view (Discover / All tracks / Radio / AI Mix / My library) | Not a second navigation |
| Live radio strip | 24/7 stations only | No play-all-shuffle duplicate |
| Discover shelves (trending / new albums / genres) | Discovery | — |
| Recommended / Editor's pick / Weekly top rails | Personalised + curated discovery | — |
| My playlists / Pinned | Personal library entry | — |
| Archive / All tracks + search | Deep search & full list | — |
| Announcement | Time-bound notice | Dismissible |

---

## 5. Feature-to-Screen Matrix (verified in repo)

| Feature | Web screen | Mobile | API group |
|---|---|---|---|
| Discover/home | `/` | HomeScreen | discover, rails |
| Archive | `/archive` | LibraryScreen | archive, tracks |
| Albums | `/albums`, `/album` | LibraryScreen | albums |
| Artists | `/artist/[slug]` | SocialProfileScreen | artists, follows |
| Tracks | `/track/[id]` | DetailSheets | tracks, stream, media |
| Playlists | `/playlist/[id]` | LibraryScreen | playlists |
| Podcasts | `/podcasts`, `/podcasts/[id]`, `/podcasts/offline` | PodcastsScreen | podcasts |
| Karaoke (+recording, pitch −6..+6) | `/karaoke` | (web-first) | karaoke |
| Listening rooms | `/room` | SocialProfileScreen | rooms |
| Radio 24/7 | `/radio/[id]`, home strip | HomeScreen | radio |
| Profiles | `/profile`, `/u/[id]`, `/profile/security` | SocialProfileScreen | me, profiles, users |
| Personal library | home (library filter), `/podcasts/offline` | LibraryScreen | me, likes, recent, sync |
| Liked tracks | home (liked) | LibraryScreen | likes |
| History | home/library | ListeningStatsModal | recent |
| Wrapped | `/wrapped` | — | (rails) |
| Car mode | `/car` | — | — |
| Embed | `/embed/track/[id]` | — | stream |
| Auth (login/register/TOTP/reset/OAuth/Telegram) | modal + `/profile/security` | AuthScreen | auth (18) |
| AI mix | home AI-mix section | ExploreScreen | ai |
| Webhooks / sources / jobs / audit / backups / keys / rules / branding / comments / duplicates / downloads / metrics / approvals | `/admin/*` (21) | MobileAdminSheet | admin (104) |
| Notifications / whats-new / events / telegram / lastfm | header + settings | SettingsModal | notifications, telegram, events, whats-new |

---

## 6. User Journeys

**J1 — Find and play a song.** Home → Search (Ctrl+K) or Archive → track row / card → Play → persistent dock. *Friction:* search entry is in the bar, not near the archive list. *Improvement:* inline search on Archive.

**J2 — Discover new music.** Home hero → Discover shelves (trending/new albums/genres) → genre chip → Archive filtered. *Friction:* genre chips are not sorted by size. *Improvement:* sort by track count desc, "see all" per rail.

**J3 — Browse artists/albums.** Album card → album page → artist link → artist page (discography / top tracks / about tabs). *Improvement:* consistent artist links across all cards.

**J4 — Create/manage playlists.** Library/home "My playlists" → create form / join-by-code / import-URL → playlist page (reorder, add tracks). *Friction:* three separate forms stacked. *Improvement:* single "new playlist" flow with tabs.

**J5 — Karaoke session.** Karaoke → pick song → mic permission → sing with synced lyrics → stop → playback → download/save. *Must not break:* recording lifecycle, pitch −6..+6. *Friction:* mic-permission feedback must be explicit.

**J6 — Join a listening room.** Room → code/entry → shared queue → sync feedback → leave. *Improvement:* clearer connection/reconnect status.

**J7 — Manage library.** Library → playlists/liked/history/offline pins → export. *Improvement:* pin/unpin feedback.

**J8 — Mobile use.** Bottom tabs (Home/Explore/Library/Podcasts/Social) → tap card → mini player → Now-Playing modal. *Improvement:* split 68KB `App.tsx`.

**J9 — Account settings.** User menu → Profile → Security (TOTP, sessions, password) → Integrations (Last.fm, Telegram). *Improvement:* move theme/language here.

---

## 7. Screen Inventory (current → proposed role)

| Screen | Current purpose | Proposed role | Main actions | Entry | Shared components |
|---|---|---|---|---|---|
| `/` home | Discovery + player host | Discovery hub | play, filter, search | logo, nav | TrackCard, DiscoverShelves, LiveRadioStrip, AiMixStudio |
| `/archive` | Full track list + filters | Deep browse/search | search, play, queue, pin | primary nav | SearchBox, RadioButton, TrackQueueMenu, PulseHeart |
| `/albums`, `/album` | Album browse/detail | Album pages | play, like, queue | primary nav | TrackCard, album header |
| `/artist/[slug]` | Artist detail | Artist page | follow, play | cards | artist header/tabs |
| `/track/[id]` | Track detail + share | Track page | play, share, copy | cards | share buttons |
| `/playlist/[id]` | Playlist detail | Playlist page | play, reorder, add | library | playlist header |
| `/podcasts*` | Podcast browse/offline | Podcast pages | play, download | primary nav | podcast cards |
| `/karaoke` | Karaoke + recording | Karaoke studio | record, pitch, save | primary nav | lyrics engine |
| `/room` | Listening room | Shared listening | join, queue, chat | More | room sync |
| `/radio/[id]` | Station page | Radio | play | primary nav | radio strip |
| `/profile`, `/profile/security` | Account | Account/settings | TOTP, sessions, password, integrations | user menu | security sections |
| `/wrapped`, `/car`, `/u/[id]`, `/embed/*` | Specialty | Keep as-is | — | More/direct | — |
| `/admin/*` (21) | Administration | Staff area (own nav) | CRUD | user menu (staff) | AdminShell |

---

## 8. Two Visual Design Directions

### Direction A — "Cinematic Dark" (evolution of current)
- **Colour:** near-black base, one brand accent, **ambient tint from the playing cover** across the page.
- **Type:** Vazirmatn, very large hero title (54px/900), tight tracking.
- **Cards:** square rounded covers, dark hover scrim + floating round play button, soft depth shadows.
- **Layout:** left sidebar + constrained content column + persistent bottom dock.
- **Strengths:** immersive, music-emotional, strong first impression, already partially implemented.
- **Weaknesses:** ambient/glass effects must be restrained or they create visual noise; heavier CSS.
- **Consequences:** keep and refine current direction; lowest rework.

### Direction B — "Editorial Light/Dark Split"
- **Colour:** flat surfaces, strong typographic hierarchy, minimal ambient, accent used only for active/CTA.
- **Type:** editorial scale, generous whitespace, list-forward (table rows) over cover-forward.
- **Cards:** compact list rows with small square art (BeMusic "compact grid"), fewer large covers on inner pages.
- **Layout:** denser, information-forward, faster scanning of a large archive.
- **Strengths:** best for a huge archive, very maintainable, less CSS risk.
- **Weaknesses:** less emotionally immersive; bigger departure from the current brand.
- **Consequences:** larger rework of inner pages, but cleaner long-term.

**Recommendation:** Direction A for the home/discovery surfaces (emotional, differentiating), borrowing Direction B's compact list rows for the Archive and Library (utility surfaces).

---

## 9. Design System Consolidation Strategy

Current split: TS tokens in `packages/ui/src/tokens.ts` + CSS variables in `apps/web/app/globals.css`.

**Problem:** some values are duplicated and have drifted (e.g. `sectionTitle`, `surface` radius/padding were changed in `tokens.ts` while `globals.css` also defines component classes).

**Migration strategy (no changes in this phase):**
1. Make `globals.css` `:root` the **single source of truth for raw values** (colours, radii, spacing scale, type scale).
2. Reduce `packages/ui/src/tokens.ts` to **references** of those CSS variables (`var(--...)`) rather than literal values, so TS components and CSS can never drift.
3. Move the `jm-*` component classes that are duplicated between pages into `packages/ui` (exported CSS), keeping page-specific overrides local.
4. Introduce a spacing/type scale as explicit tokens (`--space-1..8`, `--text-xs..3xl`).
5. Add a documented "do not add new literal colours outside `:root`" rule to CONTRIBUTING.

---

## 10. Mobile Refactoring Strategy (`apps/mobile/App.tsx`, 68KB)

1. Split by responsibility into `src/features/*` (playback, queue, auth, offline, settings, library) — no visual change.
2. Extract each modal (Now-Playing, Queue, Settings, Recap, Share, ListeningStats) into its own file.
3. Keep `expo-av` audio stack, native RTL (MainApplication.kt), and Expo 52 / RN 0.76.5 untouched.
4. Do this as a **structural refactor commit separate from any visual redesign**, each step verified by `npm run typecheck --workspace apps/mobile` and a device smoke test.
5. Only after the split, apply the mobile visual redesign.

---

## 11. Prioritised Implementation Roadmap (post-approval)

| # | Item | Priority |
|---|---|---|
| 1 | Navigation consolidation (single primary row + More + settings menu) | P1 |
| 2 | Homepage de-duplication (hero vs rail CTAs) | P1 |
| 3 | Inner route alignment (archive/album/artist/track/playlist) | P1 |
| 4 | Design-token consolidation (§9 migration) | P2 |
| 5 | Admin area alignment (21 routes) | P2 |
| 6 | Mobile `App.tsx` split (§10) then mobile redesign | P1 |
| 7 | Queue side-panel + karaoke/room polish | P2 |
| 8 | PWA/SW re-validation | P2 |
| 9 | Accessibility (WCAG 2.2 AA) documented pass | P2 |

---

## 12. Approval Gate

Phase 2 is analysis and specification only. **No code, CSS, component, dependency, schema, API, or deploy changes were made.** Implementation of §11 begins only after explicit project-owner approval.
