/**
 * The row shapes the admin routes render.
 *
 * One definition each, shared by the route that reads it and the overview that
 * counts it — the panel used to declare these inside its single page, which is
 * why a second copy of a table meant a second copy of its type.
 */
import type { GetApiV1AdminUsers200Response } from '@kanzhe/api-types';
export interface SourceRow {
  key: string;
  label: string;
  strategy: string;
  enabled: boolean;
  lastRunAt: string | null;
  totalItems: number;
  runs: number;
}

/**
 * One row of `/admin/source-health`: the ingest ledger summarised per source
 * over the last 24 hours. `runs24h === 0` means "no recorded run", not zero
 * activity — the UI must show that as a dash.
 */
export interface SourceHealthRow {
  key: string;
  label: string;
  lastRunAt: string | null;
  lastStatus: string | null;
  lastMessage: string | null;
  runs24h: number;
  failures24h: number;
  throttled24h: number;
  lastThrottleAt: string | null;
}

export interface JobRow {
  id: string;
  source: string;
  status: string;
  itemsCount: number;
  message: string | null;
  createdAt: string;
}

/**
 * Comes from the API contract, not from this file: `GET /admin/users` declares a
 * response schema, `npm run generate:api-types` turns it into a type, and a
 * change to the route now fails the web build instead of drifting silently.
 */
export type UserRow = GetApiV1AdminUsers200Response['users'][number];

export interface ArtistRow {
  id: string;
  name: string;
  slug: string;
  avatarUrl: string | null;
  bio?: string | null;
  bannerUrl?: string | null;
  verified?: boolean;
  _count?: {
    tracks: number;
    follows: number;
    aliases?: number;
  };
}

export interface QuarantineRow {
  id: string;
  title: string;
  artistName: string;
  quarantinedAt: string;
}

export interface DownloadRow {
  id: string;
  title: string;
  artist: string;
  kind: string;
  source: string;
  status: string;
  streamUrl: string | null;
  trackId: string | null;
  error: string | null;
  attempts: number;
  nextAttemptAt: string | null;
  fulfilledAt: string | null;
  createdAt: string;
}

export interface ApiKeyRow {
  id: string;
  name: string;
  prefix: string;
  scopes: string[];
  lastUsedAt: string | null;
  revokedAt: string | null;
  expiresAt: string | null;
  createdAt: string;
}

export interface WebhookRow {
  id: string;
  url: string;
  events: string[];
  enabled: boolean;
  lastStatus: number | null;
  lastDeliveryAt: string | null;
  createdAt: string;
}

export interface AuditRow {
  id: string;
  actorEmail: string | null;
  action: string;
  targetType: string | null;
  targetId: string | null;
  before?: unknown;
  after?: unknown;
  meta?: unknown;
  createdAt: string;
}

export interface DeliveryRow {
  id: string;
  event: string;
  status: string;
  attempts: number;
  responseStatus: number | null;
  error: string | null;
  nextAttemptAt: string | null;
  createdAt: string;
  webhook?: { url: string };
}

export interface BackupRow {
  name: string;
  bytes: number;
  createdAt: string;
}

export interface ScheduledJobRow {
  id: string;
  name: string;
  type: string;
  payload: { key?: string; limit?: number } | null;
  intervalMinutes: number;
  enabled: boolean;
  lastRunAt: string | null;
  nextRunAt: string | null;
  lastStatus: string | null;
  lastMessage: string | null;
  lastOperationId?: string | null;
}

export interface DupTrack {
  id: string;
  title: string;
  artistName: string;
  source: string;
  bitrate: number;
  hasStream: boolean;
  plays: number;
  likes: number;
  inPlaylists: number;
}

export interface DupCluster {
  key: string;
  confidence: string;
  tracks: DupTrack[];
}

export interface Analytics {
  totals: { users: number; tracks: number; artists: number; playlists: number; rooms: number; plays: number; follows: number };
  windows: { today: number; last7d: number; last30d: number };
  activeUsers7d: number;
  topTracks: Array<{ id: string; title: string; artistName: string; coverUrl: string | null; plays: number }>;
  topArtists: Array<{ name: string; plays: number; tracks: number }>;
  sources: Array<{ source: string; tracks: number; plays: number }>;
  byDay: Array<{ day: string; plays: number }>;
  newUsers7d?: number;
  newUsersByDay?: Array<{ day: string; count: number }>;
  growth?: {
    plays: GrowthMetric;
    newUsers: GrowthMetric;
  };
}

export interface GrowthMetric {
  current: number;
  previous: number;
  delta: number;
  /** Percent change vs the previous 7-day window; null when that window was 0. */
  percent: number | null;
}

export interface EditTrackRow {
  id: string;
  title: string;
  artistName: string;
  coverUrl: string | null;
  isFeatured: boolean;
  albumTitle?: string | null;
  genre?: string | null;
  releaseYear?: number | null;
  syncedLyrics?: string | null;
  /** Present on admin search rows (ADMIN_TRACK_SELECT). */
  isrc?: string | null;
  gainDb?: number | null;
  peak?: number | null;
  streamUrl?: string | null;
  source?: string | null;
  duration?: number | null;
  hiddenFromPublic?: boolean;
  hiddenReason?: string | null;
}

/**
 * One auto-playlist rule as `/admin/playlist-rules` returns it. `rule` is the
 * stored, server-validated query; the panel only ever echoes it back.
 */
export interface PlaylistRuleSpecRow {
  source?: string;
  artistName?: string;
  minPlays?: number;
  days?: number;
  limit?: number;
  sort?: string;
}

export interface PlaylistRuleRow {
  id: string;
  name: string;
  schedule: 'daily' | 'weekly' | 'manual';
  enabled: boolean;
  lastRunAt: string | null;
  rule: PlaylistRuleSpecRow;
  createdAt: string;
  updatedAt: string;
}

// Generated admin DTO contract (freshness checked in CI).
export type {
  AdminTrackDto,
  AdminApprovalDto,
  AdminBulkPatchDto,
  AdminBulkPatchRequest,
  AdminBulkDeletePlan,
} from './admin-dto.generated';
