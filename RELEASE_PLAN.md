# Radio Kanzhe — Release v1.0 Execution Plan

## Phase 1: Open-Source, Self-Host & Vercel Deployment
- [x] Create root `.env.example` documenting all environment variables (DB, JWT, CORS, Web URL, OAuth, Telegram, Last.fm) with zero hardcoded secrets
- [x] Create `vercel.json` for zero-friction free-tier Vercel deployment of `apps/web`
- [x] Update `README.md` with complete Local Dev, Docker Self-Host, and Vercel Cloud Deploy instructions

## Phase 2: White-Label Branding Engine & Dynamic Admin CMS
- [x] Add `BrandingConfig` model/defaults, hex/URL sanitizers, `getBranding()`, and `setBranding()` in `apps/api/src/config.ts`
- [x] Expose `GET /api/v1/branding`, `GET /api/v1/admin/branding`, and `PATCH /api/v1/admin/branding` (audited + ACL-gated)
- [x] Add i18n keys (`adminNavBranding`, etc.) in `packages/core/src/messages.ts` and register `/admin/branding` in `apps/web/app/admin/modules.ts`
- [x] Build `/admin/branding` White-Label CMS page with live preview, color pickers, hero/footer/social/SEO controls, and reset-to-defaults
- [x] Create `BrandingProvider` + `SiteFooter` and wire them into `apps/web/app/layout.tsx` and homepage hero

## Phase 3: World-Class UI/UX, Mobile Bottom Nav & Skeletons
- [x] Add `.jm-skeleton` shimmer, card hover polish, and `.jm-mobile-nav` responsive styles in `apps/web/app/globals.css`
- [x] Create `MobileBottomNav.tsx` for native Spotify/YT Music mobile tab navigation (`≤768px`)
- [x] Upgrade `RouteLoading.tsx` with modern shimmer skeleton cards

## Phase 4: Release Quality Gate & Handover
- [x] Run `npm run typecheck`, `npm run lint`, `npm run lint:tone`, `npm test`, `npm run build`, and `npm run status`
- [x] Verify live API (`/api/v1/health`, `/api/v1/branding`) and Web (`http://localhost:3100/`) return HTTP 200
- [x] Mark all tasks complete and deliver the final Release Handover Report
