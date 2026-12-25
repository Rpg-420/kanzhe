/**
 * GENERATED FILE — DO NOT EDIT BY HAND.
 * Regenerate with: node scripts/generate-admin-dto.mjs
 * Sources: apps/api/prisma/schema.prisma (Track, Approval), apps/api/src/bulk.ts
 */

/** Track scalar fields as exposed by admin routes. */
export interface AdminTrackDto {
  id: string;
  slug: string;
  title: string;
  artistName: string;
  coverCheckedAt: string | null;
  lyricsCheckedAt: string | null;
  warmCheckedAt: string | null;
  artistId: string | null;
  hiddenFromPublic: boolean;
  hiddenReason: string | null;
  albumTitle: string | null;
  trackNumber: number | null;
  discNumber: number | null;
  genre: string | null;
  releaseYear: number | null;
  coverUrl: string | null;
  streamUrl: string;
  duration: number;
  qualityBitrate: number;
  source: string;
  sourceId: string | null;
  mediaObjectId: string | null;
  coverMediaObjectId: string | null;
  isrc: string | null;
  sourceUrl: string | null;
  hasMeasuredStream: boolean;
  lastProbedAt: string | null;
  syncedLyrics: string | null;
  gainDb: number | null;
  peak: number | null;
  bpm: number | null;
  musicalKey: string | null;
  energy: number | null;
  audioCheckedAt: string | null;
  archiveSkippedAt: string | null;
  waveform: unknown | null;
  searchText: string | null;
  searchFold: string | null;
  isFeatured: boolean;
  createdAt: string;
}
/** Two-person approval row. */
export interface AdminApprovalDto {
  id: string;
  kind: string;
  resourceId: string;
  payload: string;
  requestedBy: string;
  approvedBy: string | null;
  status: string;
  createdAt: string;
  decidedAt: string | null;
}
/** Whitelisted scalar fields accepted by POST /api/v1/admin/tracks/bulk. */
export interface AdminBulkPatchDto {
  isFeatured?: boolean;
  hasMeasuredStream?: boolean;
  title?: string;
  artistName?: string;
  albumTitle?: string | number | null;
  genre?: string | number | null;
  coverUrl?: string | number | null;
  duration?: number | null;
  qualityBitrate?: number | null;
  gainDb?: number | null;
  peak?: number | null;
}

/** POST /api/v1/admin/tracks/bulk request body. */
export interface AdminBulkPatchRequest {
  ids: string[];
  patch: AdminBulkPatchDto;
}

/** POST /api/v1/admin/tracks/bulk/delete request body / plan. */
export interface AdminBulkDeletePlan {
  ids: string[];
}

export const ADMIN_BULK_MAX_IDS = 200 as const;
