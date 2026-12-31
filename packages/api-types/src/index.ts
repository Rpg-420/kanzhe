/**
 * GENERATED FILE — DO NOT EDIT BY HAND.
 * Produced by `node scripts/generate-api-types.mjs` from the running API's
 * /docs/json endpoint.
 * API: Radio Kanzhe API v0.1.0
 * Regenerate with: node scripts/generate-api-types.mjs
 * A minimal fallback is checked in so typechecks pass with no server running.
 */

/** DELETE /api/v1/admin/api-keys/{id} — path parameters */
export interface DeleteApiV1AdminApiKeysIdPathParams {
  id: string;
}

/** POST /api/v1/admin/approvals/{id}/approve — path parameters */
export interface PostApiV1AdminApprovalsIdApprovePathParams {
  id: string;
}

/** POST /api/v1/admin/approvals/{id}/reject — path parameters */
export interface PostApiV1AdminApprovalsIdRejectPathParams {
  id: string;
}

/** PATCH /api/v1/admin/artists/{id} — path parameters */
export interface PatchApiV1AdminArtistsIdPathParams {
  id: string;
}

/** POST /api/v1/admin/artists/{id}/aliases — path parameters */
export interface PostApiV1AdminArtistsIdAliasesPathParams {
  id: string;
}

/** DELETE /api/v1/admin/artists/{id}/aliases/{aliasId} — path parameters */
export interface DeleteApiV1AdminArtistsIdAliasesAliasIdPathParams {
  id: string;
  aliasId: string;
}

/** GET /api/v1/admin/backups/{name} — path parameters */
export interface GetApiV1AdminBackupsNamePathParams {
  name: string;
}

/** DELETE /api/v1/admin/backups/{name} — path parameters */
export interface DeleteApiV1AdminBackupsNamePathParams {
  name: string;
}

/** POST /api/v1/admin/backups/{name}/restore — path parameters */
export interface PostApiV1AdminBackupsNameRestorePathParams {
  name: string;
}

/** DELETE /api/v1/admin/broadcasts/sms/opt-outs/{phone} — path parameters */
export interface DeleteApiV1AdminBroadcastsSmsOptOutsPhonePathParams {
  phone: string;
}

/** GET /api/v1/admin/broadcasts/{id} — path parameters */
export interface GetApiV1AdminBroadcastsIdPathParams {
  id: string;
}

/** PUT /api/v1/admin/broadcasts/{id} — path parameters */
export interface PutApiV1AdminBroadcastsIdPathParams {
  id: string;
}

/** DELETE /api/v1/admin/broadcasts/{id} — path parameters */
export interface DeleteApiV1AdminBroadcastsIdPathParams {
  id: string;
}

/** POST /api/v1/admin/broadcasts/{id}/cancel — path parameters */
export interface PostApiV1AdminBroadcastsIdCancelPathParams {
  id: string;
}

/** POST /api/v1/admin/broadcasts/{id}/start — path parameters */
export interface PostApiV1AdminBroadcastsIdStartPathParams {
  id: string;
}

/** POST /api/v1/admin/broadcasts/{id}/test — path parameters */
export interface PostApiV1AdminBroadcastsIdTestPathParams {
  id: string;
}

/** POST /api/v1/admin/charts/{source}/run — path parameters */
export interface PostApiV1AdminChartsSourceRunPathParams {
  source: string;
}

/** DELETE /api/v1/admin/comments/{id} — path parameters */
export interface DeleteApiV1AdminCommentsIdPathParams {
  id: string;
}

/** POST /api/v1/admin/config/{key} — path parameters */
export interface PostApiV1AdminConfigKeyPathParams {
  key: string;
}

/** DELETE /api/v1/admin/credits/{id} — path parameters */
export interface DeleteApiV1AdminCreditsIdPathParams {
  id: string;
}

/** POST /api/v1/admin/downloads/resolve-url — request body */
export interface PostApiV1AdminDownloadsResolveUrlRequestBody {
  url: string;
}

/** DELETE /api/v1/admin/downloads/{id} — path parameters */
export interface DeleteApiV1AdminDownloadsIdPathParams {
  id: string;
}

/** POST /api/v1/admin/downloads/{id}/attach — path parameters */
export interface PostApiV1AdminDownloadsIdAttachPathParams {
  id: string;
}

/** POST /api/v1/admin/downloads/{id}/retry — path parameters */
export interface PostApiV1AdminDownloadsIdRetryPathParams {
  id: string;
}

/** DELETE /api/v1/admin/jobs/{id} — path parameters */
export interface DeleteApiV1AdminJobsIdPathParams {
  id: string;
}

/** PATCH /api/v1/admin/jobs/{id} — path parameters */
export interface PatchApiV1AdminJobsIdPathParams {
  id: string;
}

/** POST /api/v1/admin/jobs/{id}/run — path parameters */
export interface PostApiV1AdminJobsIdRunPathParams {
  id: string;
}

/** POST /api/v1/admin/jobs/{id}/toggle — request body */
export interface PostApiV1AdminJobsIdToggleRequestBody {
  enabled: boolean;
}

/** POST /api/v1/admin/jobs/{id}/toggle — path parameters */
export interface PostApiV1AdminJobsIdTogglePathParams {
  id: string;
}

/** GET /api/v1/admin/mail/campaigns/{id} — path parameters */
export interface GetApiV1AdminMailCampaignsIdPathParams {
  id: string;
}

/** PUT /api/v1/admin/mail/campaigns/{id} — path parameters */
export interface PutApiV1AdminMailCampaignsIdPathParams {
  id: string;
}

/** DELETE /api/v1/admin/mail/campaigns/{id} — path parameters */
export interface DeleteApiV1AdminMailCampaignsIdPathParams {
  id: string;
}

/** POST /api/v1/admin/mail/campaigns/{id}/cancel — path parameters */
export interface PostApiV1AdminMailCampaignsIdCancelPathParams {
  id: string;
}

/** POST /api/v1/admin/mail/campaigns/{id}/start — path parameters */
export interface PostApiV1AdminMailCampaignsIdStartPathParams {
  id: string;
}

/** POST /api/v1/admin/mail/campaigns/{id}/test — path parameters */
export interface PostApiV1AdminMailCampaignsIdTestPathParams {
  id: string;
}

/** DELETE /api/v1/admin/mail/canned/{id} — path parameters */
export interface DeleteApiV1AdminMailCannedIdPathParams {
  id: string;
}

/** PUT /api/v1/admin/mail/templates/{key} — path parameters */
export interface PutApiV1AdminMailTemplatesKeyPathParams {
  key: string;
}

/** DELETE /api/v1/admin/mail/templates/{key} — path parameters */
export interface DeleteApiV1AdminMailTemplatesKeyPathParams {
  key: string;
}

/** POST /api/v1/admin/mail/templates/{key}/test — path parameters */
export interface PostApiV1AdminMailTemplatesKeyTestPathParams {
  key: string;
}

/** DELETE /api/v1/admin/notes/{id} — path parameters */
export interface DeleteApiV1AdminNotesIdPathParams {
  id: string;
}

/** DELETE /api/v1/admin/notices/{id} — path parameters */
export interface DeleteApiV1AdminNoticesIdPathParams {
  id: string;
}

/** PATCH /api/v1/admin/notices/{id} — path parameters */
export interface PatchApiV1AdminNoticesIdPathParams {
  id: string;
}

/** GET /api/v1/admin/operations/{id} — path parameters */
export interface GetApiV1AdminOperationsIdPathParams {
  id: string;
}

/** DELETE /api/v1/admin/playlist-rules/{id} — path parameters */
export interface DeleteApiV1AdminPlaylistRulesIdPathParams {
  id: string;
}

/** PATCH /api/v1/admin/playlist-rules/{id} — path parameters */
export interface PatchApiV1AdminPlaylistRulesIdPathParams {
  id: string;
}

/** POST /api/v1/admin/playlist-rules/{id}/run — path parameters */
export interface PostApiV1AdminPlaylistRulesIdRunPathParams {
  id: string;
}

/** DELETE /api/v1/admin/playlists/{id} — path parameters */
export interface DeleteApiV1AdminPlaylistsIdPathParams {
  id: string;
}

/** PATCH /api/v1/admin/playlists/{id} — path parameters */
export interface PatchApiV1AdminPlaylistsIdPathParams {
  id: string;
}

/** GET /api/v1/admin/playlists/{id}/items — path parameters */
export interface GetApiV1AdminPlaylistsIdItemsPathParams {
  id: string;
}

/** POST /api/v1/admin/playlists/{id}/items — path parameters */
export interface PostApiV1AdminPlaylistsIdItemsPathParams {
  id: string;
}

/** POST /api/v1/admin/playlists/{id}/items/reorder — path parameters */
export interface PostApiV1AdminPlaylistsIdItemsReorderPathParams {
  id: string;
}

/** DELETE /api/v1/admin/playlists/{id}/items/{itemId} — path parameters */
export interface DeleteApiV1AdminPlaylistsIdItemsItemIdPathParams {
  id: string;
  itemId: string;
}

/** PATCH /api/v1/admin/podcasts/episodes/{id}/attach — path parameters */
export interface PatchApiV1AdminPodcastsEpisodesIdAttachPathParams {
  id: string;
}

/** POST /api/v1/admin/podcasts/{id}/episodes — path parameters */
export interface PostApiV1AdminPodcastsIdEpisodesPathParams {
  id: string;
}

/** POST /api/v1/admin/podcasts/{id}/refetch — path parameters */
export interface PostApiV1AdminPodcastsIdRefetchPathParams {
  id: string;
}

/** GET /api/v1/admin/quarantine — 200 response */
export interface GetApiV1AdminQuarantine200Response {
  items: Array<{
    id: string;
    title: string;
    artistName: string;
    quarantinedAt?: string;
  }>;
}

/** GET /api/v1/admin/quarantine — 403 response */
export interface GetApiV1AdminQuarantine403Response {
  error: string;
}

/** POST /api/v1/admin/quarantine/{id}/restore — path parameters */
export interface PostApiV1AdminQuarantineIdRestorePathParams {
  id: string;
}

/** PATCH /api/v1/admin/reports/{id} — path parameters */
export interface PatchApiV1AdminReportsIdPathParams {
  id: string;
}

/** DELETE /api/v1/admin/rooms/{id} — path parameters */
export interface DeleteApiV1AdminRoomsIdPathParams {
  id: string;
}

/** GET /api/v1/admin/source-config — 200 response */
export interface GetApiV1AdminSourceConfig200Response {
  configs: Array<{
    key: string;
    enabled: boolean;
    updatedAt: string;
  }>;
}

/** GET /api/v1/admin/source-config — 403 response */
export interface GetApiV1AdminSourceConfig403Response {
  error: string;
}

/** POST /api/v1/admin/source-config/{key} — request body */
export interface PostApiV1AdminSourceConfigKeyRequestBody {
  enabled: boolean;
}

/** POST /api/v1/admin/source-config/{key} — path parameters */
export interface PostApiV1AdminSourceConfigKeyPathParams {
  key: string;
}

/** POST /api/v1/admin/sources/breakers/{key}/reset — path parameters */
export interface PostApiV1AdminSourcesBreakersKeyResetPathParams {
  key: string;
}

/** POST /api/v1/admin/sources/{key}/run — query parameters */
export interface PostApiV1AdminSourcesKeyRunQuery {
  limit?: number;
}

/** POST /api/v1/admin/sources/{key}/run — path parameters */
export interface PostApiV1AdminSourcesKeyRunPathParams {
  key: string;
}

/** GET /api/v1/admin/stream-health — 200 response */
export interface GetApiV1AdminStreamHealth200Response {
  total: number;
  measured: number;
  unmeasured: number;
  healthPercent: number;
  sources: Array<{
    source: string;
    count: number;
  }>;
  recentUnmeasured: Array<{
    id: string;
    title: string;
    artistName: string;
    streamUrl: string;
    source: string;
    createdAt: string;
  }>;
}

/** GET /api/v1/admin/stream-health — 403 response */
export interface GetApiV1AdminStreamHealth403Response {
  error: string;
}

/** GET /api/v1/admin/stream-resolutions — 200 response */
export interface GetApiV1AdminStreamResolutions200Response {
  resolutions: Array<{
    query: string;
    streamUrl: string;
    source: string;
    failures: number;
    expiresAt: string;
    createdAt: string;
    updatedAt: string;
  }>;
  deadCount: number;
}

/** GET /api/v1/admin/stream-resolutions — 403 response */
export interface GetApiV1AdminStreamResolutions403Response {
  error: string;
}

/** DELETE /api/v1/admin/tasks/{id} — path parameters */
export interface DeleteApiV1AdminTasksIdPathParams {
  id: string;
}

/** PATCH /api/v1/admin/tasks/{id} — path parameters */
export interface PatchApiV1AdminTasksIdPathParams {
  id: string;
}

/** POST /api/v1/admin/tracks/{id} — path parameters */
export interface PostApiV1AdminTracksIdPathParams {
  id: string;
}

/** POST /api/v1/admin/tracks/{id}/credits — path parameters */
export interface PostApiV1AdminTracksIdCreditsPathParams {
  id: string;
}

/** POST /api/v1/admin/tracks/{id}/delete — path parameters */
export interface PostApiV1AdminTracksIdDeletePathParams {
  id: string;
}

/** POST /api/v1/admin/tracks/{id}/enrich — path parameters */
export interface PostApiV1AdminTracksIdEnrichPathParams {
  id: string;
}

/** POST /api/v1/admin/tracks/{id}/fingerprint — path parameters */
export interface PostApiV1AdminTracksIdFingerprintPathParams {
  id: string;
}

/** PATCH /api/v1/admin/tracks/{id}/gain — path parameters */
export interface PatchApiV1AdminTracksIdGainPathParams {
  id: string;
}

/** POST /api/v1/admin/tracks/{id}/measure-loudness — path parameters */
export interface PostApiV1AdminTracksIdMeasureLoudnessPathParams {
  id: string;
}

/** POST /api/v1/admin/tracks/{id}/metadata — path parameters */
export interface PostApiV1AdminTracksIdMetadataPathParams {
  id: string;
}

/** POST /api/v1/admin/tracks/{id}/reprobe — path parameters */
export interface PostApiV1AdminTracksIdReprobePathParams {
  id: string;
}

/** POST /api/v1/admin/tracks/{id}/variants — path parameters */
export interface PostApiV1AdminTracksIdVariantsPathParams {
  id: string;
}

/** DELETE /api/v1/admin/tracks/{id}/variants/{vid} — path parameters */
export interface DeleteApiV1AdminTracksIdVariantsVidPathParams {
  id: string;
  vid: string;
}

/** POST /api/v1/admin/tracks/{id}/variants/{vid}/promote — path parameters */
export interface PostApiV1AdminTracksIdVariantsVidPromotePathParams {
  id: string;
  vid: string;
}

/** GET /api/v1/admin/users — 200 response */
export interface GetApiV1AdminUsers200Response {
  users: Array<{
    id: string;
    email: string;
    displayName: string;
    role: string;
    createdAt: string;
    followers: number;
    following: number;
    username: string | null;
    phone: string | null;
    showActivity: boolean;
    phoneVerified: boolean;
    googleLinked: boolean;
    githubLinked: boolean;
    totpEnabled: boolean;
    banned: boolean;
    banExpiresAt?: string | null;
    banReason?: string | null;
    muted: boolean;
    mutedUntil?: string | null;
  }>;
  total: number;
  limit: number;
  offset: number;
}

/** GET /api/v1/admin/users — 403 response */
export interface GetApiV1AdminUsers403Response {
  error: string;
}

/** GET /api/v1/admin/users/{id} — path parameters */
export interface GetApiV1AdminUsersIdPathParams {
  id: string;
}

/** DELETE /api/v1/admin/users/{id} — path parameters */
export interface DeleteApiV1AdminUsersIdPathParams {
  id: string;
}

/** PATCH /api/v1/admin/users/{id} — path parameters */
export interface PatchApiV1AdminUsersIdPathParams {
  id: string;
}

/** POST /api/v1/admin/users/{id}/ban — path parameters */
export interface PostApiV1AdminUsersIdBanPathParams {
  id: string;
}

/** POST /api/v1/admin/users/{id}/force-logout — path parameters */
export interface PostApiV1AdminUsersIdForceLogoutPathParams {
  id: string;
}

/** POST /api/v1/admin/users/{id}/impersonate — path parameters */
export interface PostApiV1AdminUsersIdImpersonatePathParams {
  id: string;
}

/** POST /api/v1/admin/users/{id}/mute — path parameters */
export interface PostApiV1AdminUsersIdMutePathParams {
  id: string;
}

/** GET /api/v1/admin/users/{id}/notes — path parameters */
export interface GetApiV1AdminUsersIdNotesPathParams {
  id: string;
}

/** POST /api/v1/admin/users/{id}/notes — path parameters */
export interface PostApiV1AdminUsersIdNotesPathParams {
  id: string;
}

/** DELETE /api/v1/admin/users/{id}/notes/{noteId} — path parameters */
export interface DeleteApiV1AdminUsersIdNotesNoteIdPathParams {
  id: string;
  noteId: string;
}

/** POST /api/v1/admin/users/{id}/reset-2fa — path parameters */
export interface PostApiV1AdminUsersIdReset2faPathParams {
  id: string;
}

/** POST /api/v1/admin/users/{id}/reset-password — path parameters */
export interface PostApiV1AdminUsersIdResetPasswordPathParams {
  id: string;
}

/** GET /api/v1/admin/users/{id}/sessions — path parameters */
export interface GetApiV1AdminUsersIdSessionsPathParams {
  id: string;
}

/** DELETE /api/v1/admin/users/{id}/sessions/{sid} — path parameters */
export interface DeleteApiV1AdminUsersIdSessionsSidPathParams {
  id: string;
  sid: string;
}

/** POST /api/v1/admin/users/{id}/unban — path parameters */
export interface PostApiV1AdminUsersIdUnbanPathParams {
  id: string;
}

/** POST /api/v1/admin/users/{id}/unmute — path parameters */
export interface PostApiV1AdminUsersIdUnmutePathParams {
  id: string;
}

/** POST /api/v1/admin/webhooks — request body */
export interface PostApiV1AdminWebhooksRequestBody {
  url: string;
  secret?: string;
  events?: string[];
}

/** POST /api/v1/admin/webhooks/deliveries/{id}/retry — path parameters */
export interface PostApiV1AdminWebhooksDeliveriesIdRetryPathParams {
  id: string;
}

/** DELETE /api/v1/admin/webhooks/{id} — path parameters */
export interface DeleteApiV1AdminWebhooksIdPathParams {
  id: string;
}

/** PATCH /api/v1/admin/webhooks/{id} — request body */
export interface PatchApiV1AdminWebhooksIdRequestBody {
  url?: string;
  secret?: string | null;
  events?: string[];
}

/** PATCH /api/v1/admin/webhooks/{id} — path parameters */
export interface PatchApiV1AdminWebhooksIdPathParams {
  id: string;
}

/** GET /api/v1/admin/webhooks/{id}/deliveries — path parameters */
export interface GetApiV1AdminWebhooksIdDeliveriesPathParams {
  id: string;
}

/** POST /api/v1/admin/webhooks/{id}/rotate-secret — path parameters */
export interface PostApiV1AdminWebhooksIdRotateSecretPathParams {
  id: string;
}

/** POST /api/v1/admin/webhooks/{id}/test — path parameters */
export interface PostApiV1AdminWebhooksIdTestPathParams {
  id: string;
}

/** POST /api/v1/ai/prompt-playlist — request body */
export interface PostApiV1AiPromptPlaylistRequestBody {
  prompt: string;
  limit?: number;
  mood?: string;
  genres?: string[];
}

/** GET /api/v1/artists — query parameters */
export interface GetApiV1ArtistsQuery {
  q?: string;
  limit?: number;
  offset?: number;
  sort?: "name" | "popular";
}

/** GET /api/v1/artists/by-id/{id} — path parameters */
export interface GetApiV1ArtistsByIdIdPathParams {
  id: string;
}

/** GET /api/v1/artists/by-slug/{slug} — path parameters */
export interface GetApiV1ArtistsBySlugSlugPathParams {
  slug: string;
}

/** POST /api/v1/artists/{id}/follow — path parameters */
export interface PostApiV1ArtistsIdFollowPathParams {
  id: string;
}

/** DELETE /api/v1/artists/{id}/follow — path parameters */
export interface DeleteApiV1ArtistsIdFollowPathParams {
  id: string;
}

/** GET /api/v1/artists/{slug}/aliases — path parameters */
export interface GetApiV1ArtistsSlugAliasesPathParams {
  slug: string;
}

/** GET /api/v1/artists/{slug}/credits — path parameters */
export interface GetApiV1ArtistsSlugCreditsPathParams {
  slug: string;
}

/** DELETE /api/v1/auth/account — request body */
export interface DeleteApiV1AuthAccountRequestBody {
  password: string;
  confirm: string;
}

/** POST /api/v1/auth/forgot — request body */
export interface PostApiV1AuthForgotRequestBody {
  email: string;
}

/** POST /api/v1/auth/login — request body */
export interface PostApiV1AuthLoginRequestBody {
  email?: string;
  username?: string;
  identifier?: string;
  password: string;
  totpCode?: string;
}

/** POST /api/v1/auth/password — request body */
export interface PostApiV1AuthPasswordRequestBody {
  currentPassword: string;
  newPassword: string;
}

/** POST /api/v1/auth/phone/register — request body */
export interface PostApiV1AuthPhoneRegisterRequestBody {
  registerTicket: string;
  email: string;
  username?: string;
  password: string;
  displayName: string;
}

/** POST /api/v1/auth/phone/request — request body */
export interface PostApiV1AuthPhoneRequestRequestBody {
  phone: string;
}

/** POST /api/v1/auth/phone/verify — request body */
export interface PostApiV1AuthPhoneVerifyRequestBody {
  phone: string;
  code: string;
}

/** POST /api/v1/auth/register — request body */
export interface PostApiV1AuthRegisterRequestBody {
  email: string;
  username?: string;
  password: string;
  displayName: string;
}

/** POST /api/v1/auth/reset — request body */
export interface PostApiV1AuthResetRequestBody {
  email: string;
  code: string;
  password: string;
}

/** POST /api/v1/auth/verify-email — request body */
export interface PostApiV1AuthVerifyEmailRequestBody {
  token: string;
}

/** POST /api/v1/auth/verify-email/resend — request body */
export interface PostApiV1AuthVerifyEmailResendRequestBody {
  email: string;
}

/** GET /api/v1/config — 200 response */
export interface GetApiV1Config200Response {
  flags: {
    [key: string]: boolean;
  };
  mediaRouting: {
    mode: string;
    hosts: string[];
    preferHot?: boolean;
    variantToCdn?: boolean;
    hotBase?: string | null;
    directBase?: string | null;
    coverBase?: string | null;
  };
  streamCdnUrl?: string | null;
  announcement: {
    [key: string]: unknown;
  } | null;
  branding: {
    brandName: string;
    tagline: string;
    description: string;
    logoLightUrl: string;
    logoDarkUrl: string;
    faviconUrl: string;
    accentColor: string;
    secondaryColor: string;
    heroTitle: string;
    heroSubtitle: string;
    footerText: string;
    seoKeywords: string;
    socialLinks: {
      telegram: string;
      instagram: string;
      github: string;
      website: string;
    };
  };
}

/** GET /api/v1/covers/{file} — path parameters */
export interface GetApiV1CoversFilePathParams {
  file: string;
}

/** GET /api/v1/credits/{role} — path parameters */
export interface GetApiV1CreditsRolePathParams {
  role: string;
}

/** GET /api/v1/discover/albums/{source}/{id} — path parameters */
export interface GetApiV1DiscoverAlbumsSourceIdPathParams {
  source: string;
  id: string;
}

/** GET /api/v1/discover/yt-search/{q} — path parameters */
export interface GetApiV1DiscoverYtSearchQPathParams {
  q: string;
}

/** GET /api/v1/discover/yt-stream/{videoId} — path parameters */
export interface GetApiV1DiscoverYtStreamVideoIdPathParams {
  videoId: string;
}

/** GET /api/v1/health — 200 response */
export interface GetApiV1Health200Response {
  ok: boolean;
  version: string;
  uptimeSeconds: number;
  streams: {
    active: number;
    max: number;
    ips: number;
    totalRequests?: number;
    cacheHits?: number;
    relayFallbacks?: number;
    errors?: number;
    avgTtfbMs?: number;
  };
}

/** GET /api/v1/karaoke/takes/{id} — path parameters */
export interface GetApiV1KaraokeTakesIdPathParams {
  id: string;
}

/** DELETE /api/v1/karaoke/takes/{id} — path parameters */
export interface DeleteApiV1KaraokeTakesIdPathParams {
  id: string;
}

/** GET /api/v1/karaoke/takes/{id}/blob — path parameters */
export interface GetApiV1KaraokeTakesIdBlobPathParams {
  id: string;
}

/** DELETE /api/v1/me/sessions/{id} — path parameters */
export interface DeleteApiV1MeSessionsIdPathParams {
  id: string;
}

/** GET /api/v1/media/{slug} — path parameters */
export interface GetApiV1MediaSlugPathParams {
  slug: string;
}

/** POST /api/v1/playlists — request body */
export interface PostApiV1PlaylistsRequestBody {
  title?: string;
  description?: string | null;
  isPublic?: boolean;
}

/** POST /api/v1/playlists/blend — request body */
export interface PostApiV1PlaylistsBlendRequestBody {
  targetUserId: string;
  title?: string;
}

/** GET /api/v1/playlists/{id} — path parameters */
export interface GetApiV1PlaylistsIdPathParams {
  id: string;
}

/** DELETE /api/v1/playlists/{id} — path parameters */
export interface DeleteApiV1PlaylistsIdPathParams {
  id: string;
}

/** PATCH /api/v1/playlists/{id} — request body */
export interface PatchApiV1PlaylistsIdRequestBody {
  title?: string;
  description?: string | null;
  isPublic?: boolean;
}

/** PATCH /api/v1/playlists/{id} — path parameters */
export interface PatchApiV1PlaylistsIdPathParams {
  id: string;
}

/** GET /api/v1/playlists/{id}/export — query parameters */
export interface GetApiV1PlaylistsIdExportQuery {
  format?: "m3u" | "json" | "xspf" | "csv" | "nfo";
}

/** GET /api/v1/playlists/{id}/export — path parameters */
export interface GetApiV1PlaylistsIdExportPathParams {
  id: string;
}

/** POST /api/v1/playlists/{id}/invite — path parameters */
export interface PostApiV1PlaylistsIdInvitePathParams {
  id: string;
}

/** DELETE /api/v1/playlists/{id}/invite — path parameters */
export interface DeleteApiV1PlaylistsIdInvitePathParams {
  id: string;
}

/** POST /api/v1/playlists/{id}/items — path parameters */
export interface PostApiV1PlaylistsIdItemsPathParams {
  id: string;
}

/** DELETE /api/v1/playlists/{id}/items/{itemId} — path parameters */
export interface DeleteApiV1PlaylistsIdItemsItemIdPathParams {
  id: string;
  itemId: string;
}

/** POST /api/v1/playlists/{id}/members — path parameters */
export interface PostApiV1PlaylistsIdMembersPathParams {
  id: string;
}

/** DELETE /api/v1/playlists/{id}/members/{userId} — path parameters */
export interface DeleteApiV1PlaylistsIdMembersUserIdPathParams {
  id: string;
  userId: string;
}

/** PATCH /api/v1/playlists/{id}/members/{userId} — path parameters */
export interface PatchApiV1PlaylistsIdMembersUserIdPathParams {
  id: string;
  userId: string;
}

/** GET /api/v1/playlists/{id}/reactions — path parameters */
export interface GetApiV1PlaylistsIdReactionsPathParams {
  id: string;
}

/** POST /api/v1/playlists/{id}/reactions — path parameters */
export interface PostApiV1PlaylistsIdReactionsPathParams {
  id: string;
}

/** DELETE /api/v1/playlists/{id}/reactions — path parameters */
export interface DeleteApiV1PlaylistsIdReactionsPathParams {
  id: string;
}

/** POST /api/v1/playlists/{id}/reorder — path parameters */
export interface PostApiV1PlaylistsIdReorderPathParams {
  id: string;
}

/** GET /api/v1/podcasts/{id} — path parameters */
export interface GetApiV1PodcastsIdPathParams {
  id: string;
}

/** GET /api/v1/podcasts/{id}/episodes/{episodeId}/play — path parameters */
export interface GetApiV1PodcastsIdEpisodesEpisodeIdPlayPathParams {
  id: string;
  episodeId: string;
}

/** GET /api/v1/podcasts/{id}/episodes/{episodeId}/stream — path parameters */
export interface GetApiV1PodcastsIdEpisodesEpisodeIdStreamPathParams {
  id: string;
  episodeId: string;
}

/** GET /api/v1/podcasts/{id}/offline-manifest — path parameters */
export interface GetApiV1PodcastsIdOfflineManifestPathParams {
  id: string;
}

/** POST /api/v1/podcasts/{id}/subscribe — path parameters */
export interface PostApiV1PodcastsIdSubscribePathParams {
  id: string;
}

/** DELETE /api/v1/podcasts/{id}/subscribe — path parameters */
export interface DeleteApiV1PodcastsIdSubscribePathParams {
  id: string;
}

/** DELETE /api/v1/profiles/{id} — path parameters */
export interface DeleteApiV1ProfilesIdPathParams {
  id: string;
}

/** PATCH /api/v1/profiles/{id} — path parameters */
export interface PatchApiV1ProfilesIdPathParams {
  id: string;
}

/** POST /api/v1/profiles/{id}/default — path parameters */
export interface PostApiV1ProfilesIdDefaultPathParams {
  id: string;
}

/** GET /api/v1/profiles/{id}/history — path parameters */
export interface GetApiV1ProfilesIdHistoryPathParams {
  id: string;
}

/** POST /api/v1/profiles/{id}/history — path parameters */
export interface PostApiV1ProfilesIdHistoryPathParams {
  id: string;
}

/** GET /api/v1/profiles/{id}/likes — path parameters */
export interface GetApiV1ProfilesIdLikesPathParams {
  id: string;
}

/** PUT /api/v1/profiles/{id}/likes/{trackId} — path parameters */
export interface PutApiV1ProfilesIdLikesTrackIdPathParams {
  id: string;
  trackId: string;
}

/** DELETE /api/v1/profiles/{id}/likes/{trackId} — path parameters */
export interface DeleteApiV1ProfilesIdLikesTrackIdPathParams {
  id: string;
  trackId: string;
}

/** GET /api/v1/radio/stations/{slug} — path parameters */
export interface GetApiV1RadioStationsSlugPathParams {
  slug: string;
}

/** POST /api/v1/radio/stations/{slug}/listen — path parameters */
export interface PostApiV1RadioStationsSlugListenPathParams {
  slug: string;
}

/** GET /api/v1/requests/{id} — path parameters */
export interface GetApiV1RequestsIdPathParams {
  id: string;
}

/** POST /api/v1/rooms/members/{userId}/kick — path parameters */
export interface PostApiV1RoomsMembersUserIdKickPathParams {
  userId: string;
}

/** POST /api/v1/rooms/members/{userId}/mute — path parameters */
export interface PostApiV1RoomsMembersUserIdMutePathParams {
  userId: string;
}

/** POST /api/v1/rooms/queue/{itemId}/vote — path parameters */
export interface PostApiV1RoomsQueueItemIdVotePathParams {
  itemId: string;
}

/** GET /api/v1/share/clip/{id} — path parameters */
export interface GetApiV1ShareClipIdPathParams {
  id: string;
}

/** GET /api/v1/sitemap-data — query parameters */
export interface GetApiV1SitemapDataQuery {
  kind: "tracks" | "artists" | "playlists" | "summary";
  offset?: number;
  limit?: number;
}

/** POST /api/v1/stream/{id}/prefetch — path parameters */
export interface PostApiV1StreamIdPrefetchPathParams {
  id: string;
}

/** GET /api/v1/stream/{trackId} — path parameters */
export interface GetApiV1StreamTrackIdPathParams {
  trackId: string;
}

/** GET /api/v1/stream/{trackId}/variant/{variantId} — path parameters */
export interface GetApiV1StreamTrackIdVariantVariantIdPathParams {
  trackId: string;
  variantId: string;
}

/** GET /api/v1/tracks — query parameters */
export interface GetApiV1TracksQuery {
  q?: string;
  ids?: string;
  limit?: number;
  offset?: number;
}

/** GET /api/v1/tracks/by-slug/{slug} — path parameters */
export interface GetApiV1TracksBySlugSlugPathParams {
  slug: string;
}

/** GET /api/v1/tracks/{id} — path parameters */
export interface GetApiV1TracksIdPathParams {
  id: string;
}

/** GET /api/v1/tracks/{id}/comments — path parameters */
export interface GetApiV1TracksIdCommentsPathParams {
  id: string;
}

/** POST /api/v1/tracks/{id}/comments — path parameters */
export interface PostApiV1TracksIdCommentsPathParams {
  id: string;
}

/** DELETE /api/v1/tracks/{id}/comments/{commentId} — path parameters */
export interface DeleteApiV1TracksIdCommentsCommentIdPathParams {
  id: string;
  commentId: string;
}

/** GET /api/v1/tracks/{id}/credits — path parameters */
export interface GetApiV1TracksIdCreditsPathParams {
  id: string;
}

/** POST /api/v1/tracks/{id}/like — path parameters */
export interface PostApiV1TracksIdLikePathParams {
  id: string;
}

/** DELETE /api/v1/tracks/{id}/like — path parameters */
export interface DeleteApiV1TracksIdLikePathParams {
  id: string;
}

/** GET /api/v1/tracks/{id}/lyrics — path parameters */
export interface GetApiV1TracksIdLyricsPathParams {
  id: string;
}

/** GET /api/v1/tracks/{id}/lyrics/translate — path parameters */
export interface GetApiV1TracksIdLyricsTranslatePathParams {
  id: string;
}

/** POST /api/v1/tracks/{id}/plays — path parameters */
export interface PostApiV1TracksIdPlaysPathParams {
  id: string;
}

/** GET /api/v1/tracks/{id}/provenance — path parameters */
export interface GetApiV1TracksIdProvenancePathParams {
  id: string;
}

/** GET /api/v1/tracks/{id}/radio — query parameters */
export interface GetApiV1TracksIdRadioQuery {
  limit?: number;
}

/** GET /api/v1/tracks/{id}/radio — path parameters */
export interface GetApiV1TracksIdRadioPathParams {
  id: string;
}

/** GET /api/v1/tracks/{id}/similar — path parameters */
export interface GetApiV1TracksIdSimilarPathParams {
  id: string;
}

/** GET /api/v1/tracks/{id}/variants — path parameters */
export interface GetApiV1TracksIdVariantsPathParams {
  id: string;
}

/** GET /api/v1/tracks/{id}/versions — path parameters */
export interface GetApiV1TracksIdVersionsPathParams {
  id: string;
}

/** GET /api/v1/tracks/{id}/waveform — path parameters */
export interface GetApiV1TracksIdWaveformPathParams {
  id: string;
}

/** GET /api/v1/users/{id} — path parameters */
export interface GetApiV1UsersIdPathParams {
  id: string;
}

/** GET /api/v1/users/{id}/badges — path parameters */
export interface GetApiV1UsersIdBadgesPathParams {
  id: string;
}

/** POST /api/v1/users/{id}/follow — path parameters */
export interface PostApiV1UsersIdFollowPathParams {
  id: string;
}

/** DELETE /api/v1/users/{id}/follow — path parameters */
export interface DeleteApiV1UsersIdFollowPathParams {
  id: string;
}

/** GET /api/v1/users/{id}/followers — path parameters */
export interface GetApiV1UsersIdFollowersPathParams {
  id: string;
}

/** GET /api/v1/users/{id}/following — path parameters */
export interface GetApiV1UsersIdFollowingPathParams {
  id: string;
}

/** GET /api/v1/users/{id}/radio — path parameters */
export interface GetApiV1UsersIdRadioPathParams {
  id: string;
}

/** GET /api/v1/whats-new — 200 response */
export interface GetApiV1WhatsNew200Response {
  serverTime: string;
  since: string;
  total: number;
  items: Array<{
    id: string;
    title: string;
    artistName: string;
    source: string;
    coverUrl?: string;
    duration?: number;
    createdAt: string;
  }>;
}

/** GET /rest/{*} — path parameters */
export interface GetRestPathParams {
  "*": string;
}

/** PUT /rest/{*} — path parameters */
export interface PutRestPathParams {
  "*": string;
}

/** POST /rest/{*} — path parameters */
export interface PostRestPathParams {
  "*": string;
}

/** DELETE /rest/{*} — path parameters */
export interface DeleteRestPathParams {
  "*": string;
}

/** OPTIONS /rest/{*} — path parameters */
export interface OptionsRestPathParams {
  "*": string;
}

/** HEAD /rest/{*} — path parameters */
export interface HeadRestPathParams {
  "*": string;
}

/** PATCH /rest/{*} — path parameters */
export interface PatchRestPathParams {
  "*": string;
}

/** TRACE /rest/{*} — path parameters */
export interface TraceRestPathParams {
  "*": string;
}
