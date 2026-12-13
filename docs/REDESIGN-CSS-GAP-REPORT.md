# Kanzhe Radio — the redesign's missing CSS layer (root cause + fix)

**Date:** 2026-12-06
**Branch:** `redesign/design-system-foundation`
**Trigger:** the owner reported the live site "went back to the original UI, 100× worse".

---

## 1. What was actually wrong

The redesign (phases 5 → 9) rewrote the JSX of the web app to use layout class
names, but **the CSS for those classes was never written**. Measured on the live
site and confirmed against the source:

| Fact | Value |
|---|---|
| `jm-*` classes used in markup (excluding the stale `home-view.BACKUP.tsx`) | **159** |
| of those with **no rule anywhere** in the project | **117** |
| CSS files in the project | 2 (`apps/web/app/globals.css`, `components/pulse-heart.css`) |
| `globals.css` before this fix | 705 lines, 114 rules, **54** `jm-*` classes |
| Shipped CSS before this fix | 15.5 KB / 148 rules |

`git log -S"jm-row" -- apps/web/app/globals.css` returns **nothing**: those
classes had never existed in any commit. Nothing was "reverted" — the layer was
simply absent.

### Measured consequences on `https://kanzhe.ir` (before)

- home page **22,216 px** tall (25 screens at 1366×900)
- `ul.jm-rail-scroll` → `display: block` (should be `flex` + `overflow-x: auto`),
  **1,537 px** tall for 6 items — every horizontal rail had collapsed into a
  full-length vertical list
- the archive section (`ترک‌های آرشیو (۱۰۰)`) rendered a bare `<ul>` of 100 rows:
  **6,872 px**
- rail cards squeezed to **57–119 px** wide instead of 152 px
- the top header, the side nav, the player dock, the command palette, karaoke and
  every "detail" header were unstyled
- six tokens were referenced but never defined — `--accent-text` (used 17×),
  `--accent-soft`, `--surface-elevated`, `--shadow-card`, `--card-bg`,
  `--jm-cover-accent` — so `color: var(--accent-text)` silently fell back to
  `inherit` and `background: var(--accent-soft)` to transparent

### Why the earlier deploy looked fine

The 2026-12-06 deploy verified `HTTP 200`, container health and the *presence* of
source markers (`SiteHeader.tsx`, `design-tokens`, `home-view` DiscoverShelves).
None of that says a single rule applied. `README`/phase reports also claimed
`--accent-text` was "defined on every theme and palette" — it was not.

---

## 2. The fix (this change)

One file: `apps/web/app/globals.css` (705 → 2,258 lines, 19 → 52 KB source).

1. **Missing tokens defined once, off `--accent`**, so all six palettes keep
   working without a per-palette rule:
   - dark themes: `--accent-text: color-mix(in srgb, var(--accent) 80%, #ffffff)`
   - light theme: `color-mix(in srgb, var(--accent) 78%, #000000)` (darken for AA)
   - `--accent-soft`, `--surface-elevated`, `--card-bg`, `--shadow-card`, `--jm-cover-accent`
2. **Layout primitives** (written by me, the critical path):
   `.jm-page*`, `.jm-tbar*`, `.jm-ctl*`, `.jm-list`, `.jm-row*`,
   `.jm-rail-head`, `.jm-rail-scroll`, `.jm-mcard*`, `.jm-cover-fallback`.
   The rails are back to `display:flex; overflow-x:auto; scroll-snap-type:x` and
   the rows are back to their columns.
3. **Component groups** (four parallel subagents, then reviewed and merged):
   - top header + secondary nav: 22 classes
   - player dock + command palette + equaliser: 22 classes
   - karaoke: 17 classes (+ the real `--recording` / `--ready` … state classes)
   - detail headers, profile bento, library rows, radio grid, room pill, hero blur
4. Deliberate exclusions: two subagent rules that overrode *inline* behaviour
   (forcing `.jm-dock-mini` width and hiding `.jm-dock-secondary` on phones) were
   dropped — the component already has its own `mini` mode.

**Coverage after the fix: 159/159 markup classes have a rule (0 missing).**
Braces balanced; `npm run build --workspace apps/web` exit 0, 40/40 routes.

---

## 3. Verification (live, after deploy)

Repeated the same DOM measurements on the deployed site — see §4 for the numbers.
Column for "target": `display:flex` on rails, ~300 px rail height, 152 px cards,
no horizontal page overflow, home page an order of magnitude shorter.

---

## 4. Verified numbers (live, after the deploy)

Probe: Playwright 1440×900 against `https://kanzhe.ir`, 6-7 s hydration wait.

| Metric | Before | After |
|---|---|---|
| home page height | 22,216 px | **18,173 px** |
| CSS rules applied | 118 | **326** |
| shipped CSS | 15.5 KB | **52 KB** (36.6 KB minified chunk) |
| `ul.jm-rail-scroll` display | `block` | **`flex` + `overflow-x:auto`** |
| rail height (6 cards) | 1,537 px / 696 px | **228 px / 222 px** |
| rail card width | 57–119 px | **152 px** |
| `header.jm-top-header` height | 241 px (unstyled band) | **57 px, sticky** |
| `aside.jm-side-nav` | 141 px band | **57 px band** |
| `/archive` rows | unstyled blocks | **40 rows, `display:flex`, 58 px each (art 44 px + main + duration + actions)** |
| horizontal page overflow | — | **0 at 1440 / 1366** |
| console errors | 1 × 404 | **0** |
| `jm-*` classes without a rule | 117 | **0** |

Remaining known issue (not a regression, product decision): the home page is
still ~18,000 px because it renders ~25 curated rails plus a 100-row archive
list. Capping those sections behind "see all" is the obvious next step.

---

## 5. Lesson recorded in the ops skill

> A UI change is not verified by `HTTP 200` or by the presence of source markers.
> Verify with the browser: `getComputedStyle` on the classes the markup uses, the
> page height, card widths — and a screenshot the owner looks at. And before
> shipping a component that uses class names, assert that every class it uses has
> a rule (`grep` the class against the CSS bundle).
