# Platform apps — design brief (mostly not implemented in this repo)

These features are **separate deliverables** with their own build targets and
review processes. They cannot be shipped by adding a route to this Next.js app;
pretending otherwise would produce a fake toggle, not a widget. This document
records the contracts they would consume so the work can start without
rediscovering the API.

> Status (2026-12-21): an Android **home-screen widget already exists** in the
> mobile app (`KanzheWidgetProvider.kt` + `res/layout/kanzhe_widget.xml`, registered
> in `AndroidManifest.xml`). The iOS WidgetKit widget, the Android Glance rewrite
> and the other sections below are still unimplemented.

## Home-screen widget (iOS WidgetKit / Android Glance)

- **Target**: a new app extension/project, not `apps/web`.
- **Data contract**: `GET /api/v1/sync` (session token stored in the shared
  keychain / encrypted prefs) gives `trackId`, `position`, `playing`, `shuffle`,
  `repeat`, `queueIds`. Widgets are read-only snapshots; taps deep-link to
  `kanzhe://play?trackId=…` handled by the mobile app.
- **Refresh**: timeline entries every 15 min, plus a `reloadAllWidgets()` call
  from the mobile app on transport change. No background polling from the widget.
- **Honesty rule**: show "not playing" rather than a guessed cover or position.

## CarPlay / Android Auto

- **Target**: a media-source extension in the mobile app project.
- **Data contract**: the existing `/api/v1/tracks` for the catalog,
  `/api/v1/stream/:id` (same-origin proxy) for audio, and the shared
  `PlayerEngine` for queue order. Voice search maps to `/tracks?q=`.
- **Constraints**: no custom views beyond the platform template; playback must
  continue when the phone screen is off, so the native audio session (not the
  web MediaSession shim) owns transport.
- **Safety**: disallow browsing while driving beyond the platform's own
  guarded templates; no video content in the car surface.

## Reels / short-video clips

- **Target**: a separate media pipeline (upload/transcode/CDN) plus a feed UI.
- **Data contract**: a future `Clip` row keyed to a real `Track` (no orphan
  media), with `duration <= 60s`, vertical aspect ratio and a moderation state.
- **Reuse**: the existing `Like`, `PlayEvent`, `TrackComment` and admin `audit`
  infrastructure for engagement and moderation; the same ACL for publish.
- **Honesty rule**: a clip without a resolvable source file stays in
  `PENDING`, exactly like `DownloadTask` — never presented as playable.

None of the above exists today. Implementing any of it means a new project and
a new review/deployment path; this repo can only provide the API contracts.
