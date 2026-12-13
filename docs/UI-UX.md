# UI/UX Design System — Kanzhe Radio

<div dir="rtl">

طراحی از اول فارسی است؛ RTL حالت پیشفرض (نه معکوسشدهی LTR) و تمام متنها با لحن انسانی.

</div>

This document is the binding design spec for all surfaces (web, mobile, desktop,
admin). It encodes four sources: the **unslop** anti-AI-design canon, the
**FarsiUI** Persian-first component system, the **Awesome Persian Fonts**
collection, and the **لحن من (lahne-man)** Persian tone rules — each mapped to a
concrete practice below.

> **Status (2026-10-16):** this is the binding design *spec*. The tokens now live
> in `packages/ui` (`tokens.ts`, a dependency of `apps/web`) and are mirrored into
> CSS variables in `apps/web/app/globals.css` (dark-first, accent `#1db9a3`);
> Vazirmatn is the typeface. `packages/ui` also ships the shared primitives
> (`components.tsx`). The unslop detector and the لحن من skill are now vendored
> in this repo (`scripts/unslop/`, `.opencode/skills/lahne-man/`) so the design
> and tone gates are reproducible on any machine, not just the author's.

---

## 1. Typography — Persian from the font file up

- **UI font: Vazirmatn** (variable weight, OFL — the workhorse Persian sans:
  covers UI text, numbers, and Latin glyph harmony).
- **Display/headlines: Estedad or Arad** (variable) — more character for the
  Now-Playing hero and artist pages.
- **Digits: Persian (۰۱۲۳۴۵۶۷۸۹) as the default locale style**, Latin digits
  only inside technical views (server logs, IDs, analytics admin).
  One `formatNumber` helper in `packages/core` — never `toLocaleString` ad hoc.
  On the web, reach it through `useLocale().num`/`.date`/`.dateTime`, which
  follow the active locale (Latin digits and Gregorian dates for en).
- **Half-space (نیمفاصله ZWNJ) discipline**: «می‌شود» displays with ZWNJ
  (display normalization) while search normalizes ZWNJ→space — two purposes,
  two functions (lesson carried from the search skeleton pipeline).
- Fallback chain: `Vazirmatn, 'Segoe UI', Tahoma, sans-serif` — Tahoma is the
  last resort only; never let a Windows default read as "the design".
- Serif options (Amiri/Sahel family) reserved for editorial surfaces (About,
  blog if any), not UI chrome. Full curated list lives in the
  Awesome-Persian-Fonts repo (linked in References) — anything we ship must be
  OFL/GPL, never a licensed TTF.

## 2. Language & tone — لحن من rules as a manual review style

All Persian microcopy follows the **lahne-man** rules (MIT). Run the installed
skill manually over each user-facing string batch; this is a review convention,
not a CI-enforced lint:

- ❌ No «در دنیای امروز», «لازم به ذکر است», «حقیقت این است» openers.
- ❌ No unsupported «انقلابی / بی‌نظیر / تحولآفرین / نقطه عطف».
- ❌ No robotic triplets and over-symmetric sentence rhythm.
- ❌ No unattributed «کارشناسان معتقدند / تحقیقات نشان میدهد».
- ✅ Keep conversational voice, hedging («شاید», «به نظرم»), deliberate
  informality — sanitized-corporate Persian is a bug.
- Empty states / errors / toasts are written like a person talking, not like a
  legal notice. Example: not «عملیات با خطا مواجه شد» but «این آهنگ لود نشد — یک
  بار دیگه امتحان کن».
- Mixed fa/en is normal; Latin tokens (code, URLs, versions) pass through
  untouched.

## 3. Anti-slop canon — what the UI must never do

We adopt the **unslop** discipline (detector + canon; skill installed locally)
as a manual review checklist for every new screen, not as a CI gate:

- ❌ purple/blue gradient hero buttons; gradient-on-gradient anything
- ❌ emoji as feature icons
- ❌ three identical equal-width feature cards under every section
- ❌ floating "chirurgical" glassmorphism cards with 40% blur everywhere
- ❌ generic dashboard KPI tiles with meaningless sparkline confetti
- ❌ stock-3D renders, random testimonial walls, fake logo strips
- ✅ if a card grid is needed, media-led (cover art IS the visual) not icon-led
- ✅ every screen must survive the question: «قهرمان صفحه، لحظهی پخش است»
  — the Now-Playing surface is the hero; navigation serves it, never competes.

Process: before PR review, manually run the unslop audit (`unslop-audit`, when
available locally) against the canon and resolve every RED/B-1 finding before
requesting merge. Required for landing-page surfaces by reviewer convention;
no repository CI job currently enforces it.

## 4. Layout, RTL & the Persian-ready component kit

- Base component kit: **`packages/ui`** (`tokens.ts` + `components.tsx`, consumed
  by web/mobile). **FarsiUI** (MIT, shadcn-compatible, ~500 components) was
  evaluated in 2026-11 but **not adopted**: it requires Tailwind v4 + shadcn
  tokens, which would duplicate our CSS-variable design system. Its RTL/Jalali
  patterns stay as a reference.
- **Farsify** (FCL v1.0) was evaluated separately in 2026-11. Its dependency-free
  Pulse Heart is adapted for playlist reactions in
  `apps/web/app/components/pulse-heart.tsx` with RTL/reduced-motion behavior and
  fa/en counts. `clsx`/`tailwind-merge` were removed rather than introducing
  Tailwind; the FCL is retained in `FARSIFY-LICENSE.md`. The component remains
  app-local under the larger-product exception and is not republished as a kit.
- RTL rules that must hold everywhere:
  - mirror icons: back/forward, chevrons, progress arrows, "next track" is
    visually LEFT-pointing in RTL context; play/pause/next-media glyphs are the
    only non-mirrored ones (industry standard).
  - `dir="auto"` on user-generated content (comments may be English).
  - logical CSS properties only (`margin-inline-start`, never `margin-left`).
  - media-player exceptions (seekbar direction, waveform) follow media-player
    convention — LTR — and are marked as intentional in code comments.
- Charts/screens with numbers (analytics) keep LTR axes; labels translate.

## 5. Visual language

- **The cover art is the visual.** Cards are media-led (art), text supports.
- Dark-first palettes; accent color may derive from the current album art
  (theme-from-art idea) but must pass AA contrast (4.5:1 body, 3:1 large).
- Spacing scale 4/8/12/16/24/32/48; border radius tokens (sm 8 / md 12 / lg 20 /
  full) — no one-off values; use the `packages/ui` tokens (`tokens.ts`), whose
  colours resolve to the CSS variables in `apps/web/app/globals.css`.
- Motion: 150–250ms, ease-out; page transitions subordinate to the player.
  TV-off transitions, spring physics on drag interactions only.
- Empty states always show: what this list will contain + the one action that
  fills it (never a sad ghost illustration alone).
- Accessibility floor: WCAG 2.1 AA — focus rings visible (2px, accent), all
  controls reachable by keyboard, player fully operable with media keys;
  reduced-motion respects the OS setting. Audit each new surface manually with
  axe-core (wcag2a/2aa/21a/21aa) in **both** fa and en; see ROADMAP Sprint 3
  for the recorded manual evidence. This is not an automated CI axe gate.

## 6. Screen inventory (v1) & the admin surface

- Web: home (rails), search, artist, album, playlist, podcast show, Now-Playing
  full-screen, queue panel, library (liked/playlists/recent), settings,
  auth, admin.
- Admin uses a denser variant of the same tokens — sidebar RTL navigation,
  tables with measured-only numbers (every KPI traces to a table; absence is a
  state, e.g. "هنوز bytes رصد نشده").
- Mobile: bottom-tab RTL (خانه/جستوجو/کتابخانه/تنظیمات) + gesture-first player.

## 7. Tooling wired into the workflow

| Tool | Role in our pipeline |
|---|---|
| `ui-ux-pro-max` skill (installed) | design-system intelligence when inventing new screens |
| `popular-web-designs` skill (installed) | reference real production systems, not invented ones |
| unslop detector + canon | vendored at `scripts/unslop/`; `npm run lint:design` runs the deterministic detector over `apps/web/app` + `packages/ui/src` with documented exceptions (OG cards, error boundary, QR, token definitions). Canon judgement is still a manual PR review; not CI-enforced. |
| لحن من (lahne-man) skill | vendored at `.opencode/skills/lahne-man/`; `npm run lint:tone` checks the Persian catalog in `packages/core/src/messages.ts` against its cliché patterns. Use the skill itself when editing any Persian microcopy. |
| FarsiUI CLI | **evaluated, not adopted** (2026-11-23): it requires Tailwind v4 + shadcn tokens, which this repo does not use — adopting it would introduce a parallel styling system alongside `packages/ui`. Its RTL/Jalali patterns remain a reference, not a dependency. |
| Farsify `pulse-heart` | Adapted into `apps/web/app/components/pulse-heart.tsx` for the like action (FCL v1.0, notice in `FARSIFY-LICENSE.md`). Tailwind classes were replaced with the app's CSS tokens; kept inside the app, not in the shared kit, per the FCL larger-product exception. |
| Awesome-Persian-Fonts list | vetting checklist for font licensing; Vazirmatn (OFL) is bundled via `next-persian-fonts`, no runtime font CDN |

## 8. References

- unslop skill & canon — https://github.com/0design/unslop-skill
- FarsiUI — https://github.com/MiladJoodi/FarsiUI (MIT)
- Awesome Persian Fonts — https://github.com/alr-rashidi/Awesome-Persian-Fonts (MIT)
- lahne-man (لحن من) — https://github.com/RezaEsmailGol/lahne-man (MIT)
