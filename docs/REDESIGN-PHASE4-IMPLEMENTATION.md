# Kanzhe Radio — Phase 4: Design System Foundation (Implementation Report)

**Date:** 2026-12-05
**Branch:** `redesign/design-system-foundation` (created from `main`; all 169 pre-existing uncommitted changes preserved untouched)
**Status:** Design-system FOUNDATION implemented. **No visual redesign of screens performed (that is Phase 5). No deploy, push, or DB change.**

---

## 1. Files created

| File | Purpose |
|---|---|
| `packages/design-tokens/package.json` | New workspace package `@jamiomusic/design-tokens` (pure TS, no React/RN runtime dep) |
| `packages/design-tokens/tsconfig.json` | ES2022, strict, Bundler resolution |
| `packages/design-tokens/src/primitives.ts` | Platform-neutral numeric primitives: `space`, `radius`, `fontWeight`, `fontSize`, `motionMs`, `zIndex` |
| `packages/design-tokens/src/colors.ts` | Canonical colours: `brand`, `themes` (dark/OLED/light), `accentPalettes` (6 palettes × accent/accentText/onAccent/accentSoft), `AccentPaletteName` |
| `packages/design-tokens/src/web-adapter.ts` | Derives CSS custom properties (`cssVariables`, `cssVariablesBlock`) |
| `packages/design-tokens/src/rn-adapter.ts` | Typed RN values (`rn`, `rnColors`, `TOUCH_TARGET = 48`) |
| `packages/design-tokens/src/index.ts` | Public exports |
| `docs/REDESIGN-PHASE4-IMPLEMENTATION.md` | This report |

## 2. Files modified

| File | Change |
|---|---|
| `package.json` (root) | `typecheck` and `build` chains now include `packages/design-tokens` first |
| `docs/REDESIGN-PHASE3-DESIGN-SYSTEM.md` | 3 corrections: top bar owns all 7 primary destinations (sidebar secondary only); phase numbering (4=DS foundation, 5=web, 6=mobile); RN accessibility props table (`accessibilityLabel/Role/State`) alongside ARIA |

`apps/web/app/globals.css` was **not** modified in Phase 4 — the web adapter is additive and the existing `:root` variables keep working unchanged.

---

## 3. Architecture decisions

1. **Package choice:** primitives live in the new `packages/design-tokens` (not `packages/ui`) because `apps/mobile` imports only `@jamiomusic/core` today; a separate dependency-free tokens package can be consumed by web, mobile and ui without adding a `packages/ui` dependency to mobile.
2. **Platform-neutral primitives are numeric** — no `px`, no `clamp()`, no CSS strings. `clamp()` fluid typography lives only in the **web adapter**.
3. **Colours defined once** in `colors.ts`; both adapters reference them — no duplicated literals.
4. **RN font scaling respected:** RN adapter emits base numeric sizes and does **not** multiply by `PixelRatio.getFontScale()` (that would double-scale).
5. **Theme persistence preserved:** the web adapter only *derives* variables; the existing `WebThemePicker` persistence and `globals.css` theme blocks are untouched.

---

## 4. Accessibility contrast results (measured)

WCAG relative luminance, `ratio = (L1+0.05)/(L2+0.05)`, AA normal-text threshold 4.5:1.

### 4.1 `--on-accent` label on accent fill (buttons, active nav pill) — after fix
| Palette | on-accent | Ratio | Verdict |
|---|---|---|---|
| teal | `#04211d` | 6.87 | AA PASS |
| violet | `#0f0720` | 4.63 | AA PASS |
| sunset | `#04211d` | 6.04 | AA PASS |
| rose | `#04211d` | 4.80 | AA PASS |
| ocean | `#04211d` | 4.60 | AA PASS |
| emerald | `#032219` | 6.64 | AA PASS |

**All six palettes now PASS AA for normal-size labels on accent fill.**

### 4.2 `--accent-text` on page background
| Palette | dark `#0b0d10` | OLED `#000000` | light `#f4f6f9` |
|---|---|---|---|
| teal | 7.89 | 8.52 | 3.46 (large-only) |
| violet | 4.59 | 4.96 | 5.64 |
| sunset | 6.94 | 7.49 | 4.64 |
| rose | 5.51 | 5.95 | 5.82 |
| ocean | 5.29 | 5.71 | 6.19 |
| emerald | 7.66 | 8.28 | 5.06 |

**dark + OLED: all six pass AA.** Light: all pass 4.5 except teal (3.46, large-only) — documented; light surfaces use the darker `--accent-text` variant and never the raw `#1db9a3`.

### 4.3 Defects found and fixed
| Palette | Before | After |
|---|---|---|
| sunset on-accent | white = **2.80** (FAIL) | `#04211d` = **6.04** (PASS) |
| rose on-accent | white = 3.53 (large-only) | `#04211d` = **4.80** (PASS) |
| ocean on-accent | white = 3.68 (large-only) | `#04211d` = **4.60** (PASS) |
| teal on-accent | (was already `#04211d` = 6.87) | unchanged |
| violet on-accent | white = 4.23 (large-only) | `#0f0720` = **4.63** (PASS) |

---

## 5. Token package structure

```
packages/design-tokens/
├── package.json        @jamiomusic/design-tokens (type: module, no runtime deps)
├── tsconfig.json
└── src/
    ├── primitives.ts   space · radius · fontWeight · fontSize · motionMs · zIndex
    ├── colors.ts       brand · themes(dark/oled/light) · accentPalettes(6) · AccentPaletteName
    ├── web-adapter.ts  cssVariables(theme,palette) → Record<string,string>  (+ cssVariablesBlock)
    ├── rn-adapter.ts   rn{space,radius,fontSize,fontWeight,motionMs,zIndex} · rnColors() · TOUCH_TARGET=48
    └── index.ts        public exports
```
Integrated into npm workspaces (`packages/*`) and the root `typecheck`/`build` Turborepo chains.

---

## 6. Tests executed and actual results

| Command | Result |
|---|---|
| `npm run typecheck --workspace packages/design-tokens` | exit 0 (after resolving 2 export-ambiguity errors) |
| `npm run typecheck` (all 9 workspaces) | exit 0 · 59s |
| `npm run lint` | exit 0 (after removing 1 unused import) |
| `npm run test` | exit 0 · **856/856 pass** (core 153, sourcer 55, ui 3, api 631, desktop 14) |
| `npm run build` (all workspaces) | exit 0 · 129s |

---

## 7. Known issues / remaining work

- `packages/design-tokens` is **additive**; `apps/web/app/globals.css` still contains its own `:root` literals. Wiring the web adapter to actually generate those variables (replacing the literals) is Phase 5 work — deliberately not done here to avoid regression risk in this foundation phase.
- `packages/ui/src/tokens.ts` still duplicates some values; consolidation into the design-tokens source is Phase 5.
- Mobile (`App.tsx`) split and mobile visual pass are Phase 6.
- Light-theme accent-as-text is large-only for all palettes (documented in §4.2) — inner-route implementation must use `--accent-text` (dark variant) for normal-size accent text on light surfaces.
- No deploy, push, or production change was made.

---

## 8. Approval gate

Phase 4 foundation is complete and all gates pass. **Stopping here and awaiting approval before Phase 5 (Complete Web Redesign).**
