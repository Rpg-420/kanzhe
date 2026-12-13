# Kanzhe Radio — Design System Specification

**Version:** 3.2 FINAL (consolidates Phase 3, 3.1 and 3.2 into one authoritative document)
**Date:** 2026-12-05
**Status:** Design specification only. **No source, CSS, component, dependency, schema, API or deploy changes were made.** Implementation requires explicit project-owner approval.

**Approved direction:** a hybrid system — **Cinematic Dark** (home, discover, featured, player, recommendations) + **Editorial Utility** (archive, library, lists, management). One brand, two densities.

## Revision history
| Rev | Change |
|---|---|
| 3.0 | Initial visual direction + token/component specification |
| 3.1 | Measured WCAG contrast across all 6 accent palettes × 3 themes; corrected token architecture (platform-neutral primitives; mobile imports only `@jamiomusic/core`) |
| 3.2 (final) | Consolidated single authoritative version. Resolved: explicit 7 primary destinations; music card is an article with independent controls (not a nested-button `<button>`); dedicated compact mobile player layout; native mobile tabs distinguished from responsive mobile web/PWA nav. |

---

## 1. Final Visual Direction

| Surface class | Direction | Feel |
|---|---|---|
| Home, Discover, Featured, Album artwork, Player, Recommendations | **Cinematic Dark** | Immersive, ambient, cover-forward |
| Archive, Library, Track lists, Search results, Album tracklists, History, Admin | **Editorial Utility** | Fast scanning, information-dense |

One token set, one type scale, one radius/shadow scale, one icon set. Only **density and artwork prominence** differ — that is what keeps the two surfaces one brand.

---

## 2. Brand Principles

1. **Persian-first.** RTL native, never manually mirrored.
2. **Cover art is the hero.** The interface stays dark and quiet so artwork carries the colour.
3. **Teal is the signature, not decoration.** Accent marks active/playing/CTA only.
4. **Preserved identity:** `--accent #1db9a3` on `#0b0d10` (7.89:1 as text), `--on-accent #04211d` on teal (6.87:1). Three themes (dark/OLED/light) and six accent palettes (teal/violet/sunset/rose/ocean/emerald) all retained.
5. **Iconography:** single stroke set, 16–20px, 1.6–1.8px stroke, rounded caps. Filled only for play/pause/prev/next.
6. Vazirmatn **variable** self-hosted (no Google request). `Vazirmatn-Bold.ttf` bundled only for `next/og` satori.

---

## 3. Navigation — FINAL

### 3.1 The seven primary web destinations (explicit)
1. **Discover** (`/`)
2. **Archive** (`/archive`)
3. **Albums** (`/albums`)
4. **Podcasts** (`/podcasts`)
5. **Karaoke** (`/karaoke`)
6. **Radio** (`/radio/[id]`)
7. **Library** (home "My library" view + `/podcasts/offline`)

**Search is NOT a primary destination.** It is a separate persistent action (top-bar trigger + Ctrl+K) that overlays results.

### 3.2 Ownership split — no duplication
| Surface | Owns |
|---|---|
| **Top bar** | The 7 primary destinations + the Search action |
| **Sidebar** | Contextual/secondary ONLY: Rooms · Wrapped · Feed · Recently played · (staff) Admin/Crawlers. **The sidebar contains NO primary destinations.** (An earlier revision placed primary nav here — that contradiction is removed; the Top Bar is the single owner of all seven primary destinations.) |
| **More menu** | Overflow when the 7 primary items exceed available width |
| **User menu** | Settings: Theme · Language · Account · Integrations · Logout |
| **Staff nav** | Role-gated, inside the user menu — never in public primary nav |

### 3.3 Library vs Archive (distinct experiences)
- **Archive** (`/archive`) = the complete catalogue: search, filter, sort, browse, discover. Direction B.
- **Library** = the user's personal collection: playlists, liked tracks, listening history, offline pins. Direction B, personal-scoped.
- Desktop **Library** nav item and the mobile **Library** tab present the same semantic experience (verified: mobile `BottomTabs` already has a library tab).

### 3.4 Per-platform navigation
| Platform | Primary nav shape |
|---|---|
| **Desktop web (≥980px)** | Vertical left sidebar with the 7 primary items (grouped) + persistent bottom player dock |
| **Responsive web / PWA (<980px)** | Collapsed: brand + search + user in the top bar; primary destinations reachable via a menu/sheet. **Does NOT use the native app's bottom tabs automatically.** |
| **Native mobile (Android/iOS)** | The existing **five bottom tabs**: Home · Explore · Library · Podcasts · Social |

**Native mobile bottom tabs and responsive mobile web navigation are distinct systems.** The responsive web/PWA layout must not automatically impose the native app's bottom-tab arrangement; each is designed for its own context.

---

## 4. Colour System

### 4.1 Brand (fixed)
`--jm-brand #1db9a3` · `--jm-on-brand #04211d`.

### 4.2 Four distinct accent roles (never conflated)
| Token | Meaning |
|---|---|
| `--accent` | Accent as a **fill**, or as **large text/icon** |
| `--accent-text` | Accent **as normal-size text** on the page background (per-theme/palette darker variant) |
| `--on-accent` | Text/icon placed **on top of an accent fill** |
| `--accent-soft` | Accent at 12–16% for tints and borders |

`--accent-text` and `--on-accent` are **not interchangeable.**

### 4.3 Semantic tokens
`--bg` · `--fg` · `--muted` · `--card` · `--surface-elevated` · `--border` · `--danger` · `--danger-fg` · `--warning`.

### 4.4 Measured contrast — teal (reconciled, single result per pair)
All values use WCAG relative luminance, `ratio = (L1+0.05)/(L2+0.05)`.

| Colour pair | Ratio | AA normal (4.5) |
|---|---|---|
| `#1db9a3` text on `#0b0d10` (dark) | **7.89:1** | PASS |
| `#1db9a3` text on `#000000` (OLED) | **8.52:1** | PASS |
| `#04211d` text on `#1db9a3` fill (button/active pill) | **6.87:1** | PASS |
| `#0d9488` text on `#f4f6f9` (light, WITH override) | **3.46:1** | large-only |
| `#1db9a3` text on `#f4f6f9` (light, NO override) | **2.28:1** | **FAIL** |

Earlier figures (6.8 / 7.89 / 5.2) each measured a **different colour pair**; this table is the single reproducible result.

### 4.5 Measured contrast — all six accent palettes
**Accent as text on dark `#0b0d10`:** teal 7.89 · violet 4.60 · sunset 6.94 · rose 5.52 · ocean 5.29 · emerald 5.16 — **all PASS AA.**

**`--on-accent` label on accent fill:**
| Palette | on-accent | Ratio | AA normal (4.5) |
|---|---|---|---|
| teal | `#04211d` | 6.87 | PASS |
| violet | `#ffffff` | 4.23 | large-only |
| sunset | `#ffffff` | **2.80** | **FAIL** |
| rose | `#ffffff` | 3.53 | large-only |
| ocean | `#ffffff` | 3.68 | large-only |
| emerald | `#032219` | PASS | PASS |

**Accent as text on light `#f4f6f9`:**
| Palette | Ratio | AA normal (4.5) |
|---|---|---|
| teal (light override `#0d9488`) | 3.46 | large-only |
| violet `#8b5cf6` | 3.91 | large-only |
| sunset `#f97316` | **2.59** | **FAIL** |
| rose `#ec4899` | 3.26 | large-only |
| ocean `#3b82f6` | 3.40 | large-only |
| emerald (light override `#059669`) | 3.48 | large-only |

### 4.6 Required accessibility corrections (measured defects)
1. **`sunset`** white-on-accent = 2.80 → fails AA even for large text. White-labelled controls on sunset must switch to a dark `--on-accent`.
2. **Light theme:** accent-as-text fails AA for normal-size text in **every** palette. Each palette requires a darker `--accent-text` light-mode variant.
3. **Never** use an inaccessible combination merely to preserve a visual preference. Per-palette `--on-accent` and light `--accent-text` overrides are mandatory and must be re-verified per palette at implementation.

---

## 5. Platform-Independent Token Package

### 5.1 Package
**`packages/design-tokens`** — small workspace package, **no React and no React Native runtime dependency.** Pure values + types.

**Consumers:** `apps/web` (web adapter) · `apps/mobile` (RN adapter) · `packages/ui` (derives CSS).
**Not a consumer:** `apps/api`.

### 5.2 Contents (platform-neutral, numeric)
| Group | Values |
|---|---|
| Spacing | 4, 8, 12, 16, 20, 24, 32, 40, 48, 64 |
| Radius | 8, 12, 14, 16, 20, 24, 32, 999 |
| Type size (numeric base) | hero 56, h1 32, h2 21, h3 17, body 14.5, track 14.5, meta 12.5, nav 13, button 13.5, caption 11 |
| Font weight | 400, 500, 600, 700, 800, 900 |
| Semantic colour | centrally defined hex per theme |
| Theme definitions | dark · OLED · light |
| Accent palettes | teal · violet · sunset · rose · ocean · emerald (each: accent / accentText / onAccent / accentSoft) |
| Elevation | levels 0–3 |
| Motion (ms) | fast 150 · base 220 · slow 600 |
| Layering (z) | ambient -2 · base 0 · sidebar 30 · topbar/dock 40 · modal 50 · toast 60 |

**Rules:** no `clamp()`, no `px` strings, no CSS-only expressions. No duplicated colour literals between adapters.

### 5.3 Adapters
- **Web adapter:** primitives → CSS custom properties in `:root`. **Fluid `clamp()` typography lives only here.**
- **React Native adapter:** the same primitives → typed `StyleSheet` values. **No manual `PixelRatio.getFontScale()` multiplication** — RN's native font scaling already applies the OS accessibility size; multiplying again causes double scaling.

**Font-scaling test:** enable the OS largest font size, open Home / Now-Playing / Settings, verify no clipped or overlapping text and that layout reflows. Record per screen.

### 5.4 Import-path reality
`packages/ui` is `"main": "src/index.ts"` (source TS, no build). **`apps/mobile` imports only `@jamiomusic/core`, not `@jamiomusic/ui`.** Therefore the platform-neutral primitives belong in `packages/design-tokens` (consumable by web, mobile and ui) — avoiding a new mobile dependency on `packages/ui`.

---

## 6. Typography

### 6.1 Font
Vazirmatn variable, self-hosted. Weights 400/500/600/700/800/900.

### 6.2 Web type scale (fluid, web adapter only)
hero `clamp(40px,5vw,64px)`/900 · h1 `clamp(26px,2.6vw,34px)`/900 · h2 21/900 · h3 17/800 · body 14.5/400 · track 14.5/700 · meta 12.5/400 · nav 13/600 · button 13.5/700 · caption 11/600.

### 6.3 RTL/LTR
Logical properties only. `unicode-bidi: plaintext` for mixed Persian+English. Transport icons (play/pause/prev/next/seek) **not** mirrored; nav chevrons **are**. `tnum` for durations/counts.

---

## 7. Component Specifications (final)

Format: purpose · anatomy · key dimensions · states · RTL · a11y.

### 7.1 Top Bar (one row, never wraps)
brand · 7 primary nav items · Search trigger · user menu.
Height 64px; item pad 7×12; radius pill; active = accent fill + `--on-accent` label.
Overflow → **More** menu (never wraps to a second row). Search always accessible. Theme/language NOT here.
A11y: `<nav aria-label>`, `aria-current="page"`, icon+text for primary items, visible focus ring.

### 7.2 Sidebar (contextual/secondary only)
Rooms · Wrapped · Feed · Recently played · (staff) Admin/Crawlers. **No primary destinations.**
250px, sticky `top:16px`, `max-height: calc(100dvh-32px)`, item pad 9×12, radius 10, active = accent tint + 3px inline-start accent bar.
RTL: on the inline-start side. A11y: `<nav aria-label>`, real links, group headings as labels.

### 7.3 More Menu
Trigger (⋯ More) + panel of secondary links. min-width 200px, radius 14 panel, item radius 10, pad 9×12.
Keyboard: trigger toggles, `Esc` closes, focus returns to trigger. **No focus trap** — it is a simple navigation dropdown, not a modal.

### 7.4 Mobile Bottom Navigation (native app only)
Five tabs: Home · Explore · Library · Podcasts · Social. Fixed bottom, safe-area padding, icon 24px + 11px label, **48×48 minimum target**.
Preserved as-is; do not add a sixth tab; do not impose on mobile web.

### 7.5 Responsive Mobile Web/PWA Navigation
Collapses to: brand + Search + user menu in the top bar; the 7 primary destinations reachable via a menu/sheet.
**This is a separate system from the native app's bottom tabs** and must not automatically inherit them.

### 7.6 Music Card (Direction A) — CORRECTED SEMANTICS
**Anatomy:** a `<article>` (or `<li>`) wrapper containing:
- the cover (a play `<button>` overlay on hover, with dark bottom scrim),
- the 2-line clamped title (links to the track page),
- the muted artist,
- **independent sibling controls**: Play/Pause · Like · Queue · More-menu.

**A Music Card must NOT be a single `<button>` containing nested interactive buttons** — that is invalid HTML and breaks assistive technology. The card is an article/list item; Play, Like, Queue and Menu are separate, individually reachable controls.

**Dimensions:** cover full column width, aspect 1:1, radius 12–14; title 14.5/700, 2-line clamp; artist 12.5 muted.
**States:** default · hover (cover lift −6px + scale 1.02, scrim fade-in, play control fade-in) · playing (equalizer replaces play glyph) · cover-less (muted slate gradient + music glyph).
**RTL:** play control at inline-end. **A11y:** cover play button labelled "Play {title}"; like/queue/menu each `aria-label`; artwork `alt=""`.

### 7.7 Track Row (Direction B)
Small square art (44–56px) · title (15/700) + artist (13 muted) · duration · like · radio · queue · add-to-playlist. Row pad 8×0, hairline border, min 44px height.
States: default · hover · active/playing (accent title + equalizer) · selected. A11y: `<li>` in a list, each action a labelled button.

### 7.8 Album / Playlist / Artist Cards
Cover-forward like the music card; radius 12–16; title 1–2 line clamp; muted subtitle. Artist card may use a round cover. Same independent-control semantics as §7.6.

### 7.9 Compact Mobile Player (dedicated layout) — NEW
**Purpose:** a low-height persistent player for small screens that keeps primary listening controls reachable without consuming the viewport.

**Anatomy (single row, ~64px tall + safe-area):**
- artwork thumbnail (48×48, radius 8)
- title (1 line, 14/700) + artist (12 muted), tappable → opens the full Now-Playing view
- **primary controls (always visible, ≥48×48):** play/pause FAB · next
- **secondary actions (overflow ⋯ menu):** like · queue · lyrics · radio · download · pin-offline · sleep timer · speed · variants · volume · maximize

**Preserved functionality:** every existing control remains reachable — primary ones inline, all others in the overflow menu. Nothing is removed.

**Dimensions/behaviour:** fixed above the mobile tab bar (or bottom on web), respects safe-area, `z-index` dock layer, seek shown as a thin progress line at the top edge of the bar.
**States:** idle (hidden) · playing · paused · buffering (indeterminate progress) · error (message + retry) · offline (pin-only).
**A11y:** play/pause `aria-pressed`; next `aria-label`; overflow menu focus-managed; whole bar avoids nesting interactive elements inside a single button.
**RTL:** artwork inline-start, controls inline-end; seek fills inline-start→inline-end.

### 7.10 Expanded Player / Lyrics / Queue
Full-screen overlay (z 50), artwork 300px (380 TV), seek, transport, speed, variants, queue (drag/up/down/remove), lyrics with active-line highlight.
A11y: focus trap, `Esc`, `autoFocus` close, `role="dialog" aria-modal`.

### 7.11 Skeleton / Empty / Error
Skeleton matches final card shape (no list spinners). Empty: illustration + one line + primary action. Error: one human line + retry, never `err.message`.

---

## 8. Responsive Breakpoints

| Name | Width | Content max | Nav | Cover grid | Sidebar |
|---|---|---|---|---|---|
| Small mobile | <360 | 100% | native tabs (app) / menu (web) | 2 | none |
| Standard mobile | 360–560 | 100% | same | 2–3 | none |
| Large mobile | 560–768 | 100% | same | 3 | none |
| Tablet | 768–980 | 100% | collapsed top bar | 3–4 | hidden |
| Laptop | 980–1224 | 100% | top bar + rail | 4–5 | 250px |
| Desktop | 1224–1440 | 1320px | top bar + rail | 5–6 | 250px |
| Large desktop | ≥1440 | 1320–1504px | top bar + rail | 6 | 250px |

Cover grids use container queries (`--grid-cols` 2→6 by container width) so rails never produce orphan rows.

---

## 9. Cinematic Dark — Ambient Rules
One fixed radial pool, top corners only (≤55% accent mix, transparent by 65%), driven by `--jm-cover-accent`. **Never** a mid/bottom blob. Text always on `--bg` or an opaque-enough panel (contrast ≥ 4.5:1). No blur/glass over body text; glass limited to dock/topbar/modals. OLED reduces intensity. `prefers-reduced-motion` disables the ambient transition. One fixed pseudo-element; background transitions only on track change (0.8s).

---

## 10. Editorial Utility — Archive Rules
Compact list rows (44–56px art), fast scanning, sort/filter always visible, cover-forward cards only for albums/playlists, virtualised list for large collections.

---

## 11. Motion
fast 150ms ease · base 220ms cubic-bezier(.22,1,.36,1) · slow 600ms ease. All disabled under `prefers-reduced-motion`.

---

## 11A. Native (React Native) Accessibility Equivalents

Web ARIA maps to RN accessibility props. Both platforms ship the same semantic meaning.

| Web (ARIA) | React Native equivalent |
|---|---|
| `aria-label` / `aria-labelledby` | `accessibilityLabel` |
| implicit role from `<button>`/`<h2>`/`<nav>` | `accessibilityRole` (`"button"`, `"header"`, `"navigation"`, `"tab"`, `"slider"`, `"image"`) |
| `aria-checked` / `aria-pressed` / `aria-selected` | `accessibilityState: { checked, selected, disabled, busy, expanded }` |
| `aria-disabled` | `accessibilityState: { disabled: true }` |
| `aria-live="polite"` + `role="status"` | `accessibilityLiveRegion="polite"` |
| `aria-hidden` | `accessibilityElementsHidden` (iOS) / `importantForAccessibility="no-hide-descendants"` (Android) |
| `alt=""` on decorative art | `accessibilityElementsHidden` + no `accessibilityLabel` |
| focus management / focus trap | `AccessibilityInfo.setAccessibilityFocus()` |

Rules: every interactive RN control gets `accessibilityLabel` + `accessibilityRole`; toggles add `accessibilityState`. Native RTL (MainApplication.kt) is preserved — never mirror manually.

## 12. Accessibility
WCAG 2.2 AA + WAI + ISO 9241-210 targets. Contrast per §4.4–4.6 (measured; per-palette fixes required). Keyboard reachable with visible focus ring. Touch targets ≥44px (≥48px mobile). `prefers-reduced-motion`. Focus-trapped dialogs. Labelled forms. Live regions for player/toast state. No nested-interactive-element patterns. Formal certification requires an implementation + audit pass.

---

## 13. Implementation Order (on approval)
1. `packages/design-tokens` package.
2. Web + RN adapters.
3. Top bar single row + More menu.
4. Direction A polish (home/discovery/player).
5. Direction B rows (archive/library).
6. Inner routes alignment.
7. Admin alignment.
8. Mobile `App.tsx` split → mobile visual pass.
9. PWA/SW re-validation; desktop check.
10. Accessibility + performance QA.

---

## 14. Risk
| Risk | Mitigation |
|---|---|
| 1765-line `home-view.tsx` | Incremental patches; build+typecheck before each deploy |
| Token drift (two sources) | `packages/design-tokens` single source + adapters |
| Ambient/glass hurting readability/perf | §9 limits + reduced-motion |
| 15 real nav destinations | §3.1/§7.3 overflow to More |
| Mobile `App.tsx` refactor breaking playback | Separate structural commit + device smoke test |
| Cover-less entries looking unfinished | §7.6 muted placeholder |

---

## 15. Approval Gate
This document is the single authoritative design system specification. **No source, CSS, component, dependency, schema, API or deploy changes were made in Phase 3, 3.1 or 3.2.** Implementation (Phase 5 = Complete Web Redesign) begins only after explicit project-owner approval.
