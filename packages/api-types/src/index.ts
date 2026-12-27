/**
 * GENERATED FILE — DO NOT EDIT BY HAND.
 * Produced by `node scripts/generate-api-types.mjs` from the running API's
 * /openapi.json endpoint (http://127.0.0.1:4010/docs/json).
 * API: Kanzhe Radio API v0.1.0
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

/** GET /api/v1/admin/backups/{name} — path parameters */
export interface GetApiV1AdminBackupsNamePathParams {
  name: string;
}

/** POST /api/v1/admin/backups/{name}/restore — path parameters */
export interface PostApiV1AdminBackupsNameRestorePathParams {
  name: string;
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

/** PATCH /api/v1/admin/podcasts/episodes/{id}/attach — path parameters */
export interface PatchApiV1AdminPodcastsEpisodesIdAttachPathParams {
  id: string;
}

/** POST /api/v1/admin/podcasts/{id}/episodes — path parameters */
export interface PostApiV1AdminPodcastsIdEpisodesPathParams {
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

/** POST /api/v1/admin/tracks/{id} — path parameters */
export interface PostApiV1AdminTracksIdPathParams {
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
    banExpiresAt: string | null;
    banReason: string | null;
    muted: boolean;
    mutedUntil: string | null;
  }>;
  total: number;
  limit: number;
  offset: number;
}

/** GET /api/v1/admin/users — 403 response */
export interface GetApiV1AdminUsers403Response {
  error: string;
}

/** PATCH /api/v1/admin/users/{id} — path parameters */
export interface PatchApiV1AdminUsersIdPathParams {
  id: string;
}

/** POST /api/v1/admin/users/{id}/force-logout — path parameters */
export interface PostApiV1AdminUsersIdForceLogoutPathParams {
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

/** GET /api/v1/config — 200 response */
export interface GetApiV1Config200Response {
  flags: {
    [key: string]: boolean;
  };
  mediaRouting: {
    mode: string;
    hosts: string[];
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
  format?: "m3u" | "json";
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

/** POST /api/v1/stream/{id}/prefetch — path parameters */
export interface PostApiV1StreamIdPrefetchPathParams {
  id: string;
}

/** GET /api/v1/stream/{trackId} — path parameters */
export interface GetApiV1StreamTrackIdPathParams {
  trackId: string;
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
