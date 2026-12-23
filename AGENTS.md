# Kanzhe Radio — agent rules

Persian-first (فارسی) music platform. Every change to the web, mobile or desktop
UI follows **`docs/PERSIAN-UI-RULES.md`** — read it before touching any screen.
It is short, and it exists because three habits already broke this product once.

## The three rules that matter most

1. **A `jm-*` class in markup must have a rule in `apps/web/app/globals.css`.**
   The 5.x redesign shipped 117 classes with no CSS: the home rails collapsed into
   vertical lists and the page grew to 22 000 px. Run `npm run check:classes`
   (wired into `npm run lint:design`) before shipping — it must print
   `205 jm-* classes used, all defined in CSS`.
2. **No emoji as UI icons.** OS emoji render differently on every device and
   cannot take the theme colour. Web icons live in
   `apps/web/app/components/Icons.tsx` (24×24, `strokeWidth={1.85}`); mobile uses
   `Ionicons`. Reaction glyphs (❤ 🔥 ⭐ 👏) in `packages/core/src/messages.ts` are
   the only exception.
3. **"HTTP 200" is not UI verification.** Check the rendered DOM with the browser
   (`getComputedStyle`, page height, card widths, no horizontal overflow at 360px
   and 1440px) and look at a screenshot.

## Hard constraints

- **RTL:** logical CSS properties only (`margin-inline-*`, `inset-inline-*`,
  `text-align: start`). Never `left/right`.
- **Colour:** only the tokens `--bg --fg --muted --accent --accent-text
  --accent-soft --card --border --danger --danger-fg --on-accent --warning`.
  No new hex values outside `globals.css`.
- **Persian copy:** formal-but-human register, ZWNJ (نیم‌فاصله), «» quotes,
  ، and ؟, no English defaults ("Oops", "Loading"), no em dashes.
- **Numbers and dates:** user-visible digits are Persian (۰–۹) via
  `formatNumber`/`faNum`; UI dates are Jalali via `@jamiomusic/core`
  (`toJalali`, `formatJalali`, `jalaliMonthLength`); the week starts Saturday;
  storage stays UTC ISO 8601 / `Asia/Tehran`.
- **Touch targets** ≥ 44×44px; spacing, sizes and radii on the project's scale.
- **Loading**: skeletons that match the final layout, never a lone spinner.
- **Motion:** 150–300ms, `transform`/`opacity` only, always honour
  `prefers-reduced-motion`.

## Verify before you finish

```bash
npm run check:classes            # class ⇄ CSS coverage
npm run typecheck && npm run lint && npm run test
npm run build --workspace apps/web
```

Android/mobile work additionally: `npx tsc --noEmit -p apps/mobile/tsconfig.json`,
and a release APK is the only build a phone can install without a Metro server
(`./gradlew assembleRelease`; debug APKs show "Could not connect to development
server").

<!-- Codex and most agents read this file; CLAUDE.md points here. -->
