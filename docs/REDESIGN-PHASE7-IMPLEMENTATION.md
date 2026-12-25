# Kanzhe Radio — Phase 7: Advanced Music Experience (Report)

**Date:** 2026-12-05
**Branch:** `redesign/design-system-foundation` (continued; all pre-existing uncommitted changes preserved)
**Status:** §1 closed, §2 verified (done in 6B), §4 RoomPanel redesigned, §6 QA green. Two §2/§3 items (Karaoke mobile, TV Mode) were **scoped out as new-feature work, not redesign** — documented below. **No deploy, push, or production change.**

---

## 1. Close Phase 6B issues (§1) — DONE

| Issue | Resolution |
|---|---|
| RTL Library filter-chip clipping | **Investigated — NOT a defect.** Re-measured programmatically via `uiautomator` bounds on the A70 (1080px screen): all four chips sit inside the safe area, `x=42…999`. «آفلاین» starts at `x=42` = the `GUTTER` padding. The earlier Vision report of a clipped first chip was a visual misread; the measured layout is correct. Corrected in the Phase 6B report. |
| Mobile playback smoke test after UI changes | **PASS.** Tapped a track from Recently Played → `PlaybackState state=3` (playing), `position 62063 → 65066` over 3s (real audio advancing), `KanzheRadioSession` registered, app alive (no crash). |
| Large system font behaviour | **PASS.** Set `font_scale 1.3` (largest), force-stopped + relaunched: Status ok, cold launch, no crash. Vision review at 1.3x: no clipped/truncated text, filter pills and card titles fit, bottom 5-tab bar intact. Only note: one card title wraps to 2 lines (fully visible, not truncated). Font scale restored to 1.0. |
| Contrast | **PASS (measured).** WCAG relative-luminance ratios from the canonical `colors.ts`: `fg/bg` = 17.67 (dark), 19.07 (OLED), 16.77 (light); `muted/bg` = 9.59, 8.22, 5.47. All pairs ≥ 4.5:1 (AA) across all three themes. |
| iOS unavailable | **Documented.** No iOS device/simulator in this environment — all on-device checks ran on Android (Samsung Galaxy A70, Android 11). |

---

## 2. Music player redesign (§2)

**Already redesigned in Phase 6B** and re-verified here — the mobile player surfaces were all restyled against Cinematic Dark in 6B:

| Surface | Status |
|---|---|
| Mobile Now Playing (expanded) — `NowPlayingModal.tsx` (1356 ln) | restyled in 6B (tokens/ELEVATION, ≥48px controls, 74px play FAB) |
| Mobile compact player — `NowPlayingBar.tsx` (270 ln) | restyled in 6B (48px art, 48px transport, seek on hairline) |
| Playback Queue — `QueueSheetModal.tsx` | restyled in 6B |
| Lyrics interface — in `NowPlayingModal` (38 refs) | present, restyled in 6B |
| Sleep Timer — in `NowPlayingModal` (13 refs) | present, styled in 6B |
| Playback Settings (speed / EQ / variants) | present, styled in 6B |
| **TV Mode** | **DOES NOT EXIST anywhere in the repo** (web, mobile, desktop) — scoped out, see §5 |

**Preserved (verified by git-diff audit in 6B and the playback smoke test here):** expo-av playback logic, MediaSession, queue, waveform, downloads, offline playback, background audio.

---

## 3. Karaoke (§3) — SCOPED OUT (does not exist on mobile)

Inspected before modifying anything, as instructed:

- **Backend:** fully exists — `/api/v1/karaoke/takes` (GET list, POST create, GET one, GET blob, DELETE), registered in `server.ts`.
- **Web:** fully exists — `apps/web/app/karaoke/page.tsx` (629 lines) with `MediaRecorder`, mic capture, pitch shifting, synchronised lyrics.
- **Mobile:** **zero references** to karaoke anywhere in `apps/mobile` — there is no existing implementation to redesign.

Building a mobile karaoke experience is therefore **new feature work, not a redesign**: it requires porting the 629-line web screen to React Native, a **new native microphone permission**, audio recording via expo-av/MediaRecorder, and pitch-shifting (−6…+6) audio processing. That is beyond a visual-redesign pass and touches a new runtime permission, so per the phase rules ("review the existing implementation before modifying anything", "do not invent backend features", "do not modify API contracts without approval") it was **not built** here and is flagged for explicit approval as its own gated effort.

---

## 4. Listening Rooms (§4) — RoomPanel redesigned

`apps/mobile/src/RoomPanel.tsx` (223 ln, rendered inside `SocialProfileScreen`) redesigned to the Editorial Utility language:

**Defects found and fixed:**
- **27 magic numbers** (hard-coded gaps/paddings/fontSizes/radii) → replaced with `SPACE` / `RADIUS` / `TYPE` / `typeStyle` from `ui/tokens` (15 targeted replacements, all applied).
- **Emoji reaction buttons under 48px** (was `padding 8/4`) → new `reactionBtn` style with `minWidth/minHeight: 48`, plus `accessibilityRole="button"`, `accessibilityLabel`, and `accessibilityState.selected` for the active reaction.
- **Hairline borders** (`StyleSheet.hairlineWidth`) replace 1px borders; room/party rows get `minHeight: 48`.
- Input radius/padding now use `RADIUS.sm` / `SPACE.sm`.

**Deliberately NOT added (would be inventing UX the design removed):** prominent reconnect / error / sync-state banners. `useRooms.ts` uses a 10s poll and **intentionally swallows fetch errors** — the code comment states the room list "is a nicety, playback still works". Elevating error/reconnect states would contradict that graceful-degradation design and, for sync, would require backend support the mobile room API surface does not expose. Documented rather than invented.

**Preserved:** all existing room APIs (`/rooms`, `/rooms/join`, `/rooms/leave`, `/rooms/messages`, `/rooms/state`), join/create/leave/vote/react logic, the 10s party-queue poll.

---

## 5. Scope decisions (documented for review)

| Item | Decision | Reason |
|---|---|---|
| Mobile Karaoke (§3) | Not built — new feature, needs approval | No existing mobile impl; needs new mic permission + recording + pitch-shift |
| TV Mode (§2) | Not built — does not exist in repo | No web/mobile/desktop implementation to redesign |
| Rooms reconnect/error/sync banners (§4) | Not added | Contradicts the intentional graceful-degradation design; sync needs backend support not exposed on mobile |

---

## 6. Quality assurance (§6)

| Check | Result |
|---|---|
| `npm run typecheck --workspace apps/mobile` | exit 0 |
| `npx eslint apps/mobile/src/RoomPanel.tsx --max-warnings 0` | exit 0 |
| `npm run lint` (project-wide) | exit 0 |
| `npm run test` (root) | exit 0 · **856/856 pass** |
| `./gradlew assembleDebug` | BUILD SUCCESSFUL (2m16s) |
| On-device playback smoke test | PASS (state=3, position advancing, no crash) |
| Large-font (1.3x) on-device | PASS (no clipping/crash) |
| Contrast (3 themes, measured) | PASS (all ≥ 4.5:1 AA) |

---

## 7. Outstanding issues

1. **Mobile Karaoke** — does not exist; building it is new feature work requiring mic permission + recording + pitch-shift. Needs explicit approval as a separate gated effort.
2. **TV Mode** — does not exist anywhere in the repo.
3. **iOS** — no iOS device/simulator in this environment; all on-device checks ran on Android.
4. **Rooms reconnect/error/sync banners** — intentionally not added (graceful-degradation design + no mobile sync API surface).
5. **No deploy, push, or production change.**

---

## 8. Approval gate

§1 (all four 6B issues closed/verified), §2 (player verified — done in 6B), §4 (RoomPanel redesigned to Editorial Utility), and §6 (QA green: lint, 856/856 tests, Android build, on-device playback/large-font/contrast) are complete. §3 (Karaoke) and TV Mode were scoped out as new-feature work and documented. **Stopping here; awaiting approval before Phase 8.**
