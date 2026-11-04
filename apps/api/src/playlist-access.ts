/**
 * Playlist roles, kept pure so the authorization rules are testable without a
 * database. Ownership lives on `Playlist.ownerId`; collaborators live in
 * `PlaylistMember` and can only be `editor` or `viewer`.
 */
export type PlaylistRole = 'owner' | 'editor' | 'viewer';

export const PLAYLIST_MEMBER_ROLES = ['editor', 'viewer'] as const;

export function isMemberRole(value: unknown): value is (typeof PLAYLIST_MEMBER_ROLES)[number] {
  return value === 'editor' || value === 'viewer';
}

/** The caller's role on a playlist, or null when they have no access. */
export function playlistRole(
  ownerId: string,
  userId: string | null | undefined,
  membership: { role: string } | null | undefined,
): PlaylistRole | null {
  if (!userId) return null;
  if (ownerId === userId) return 'owner';
  return isMemberRole(membership?.role) ? membership.role : null;
}

/** Owners and editors may add/remove items; viewers are read-only. */
export function canEditPlaylist(role: PlaylistRole | null): boolean {
  return role === 'owner' || role === 'editor';
}

/** Only the owner may rename, publish, delete, invite or change member roles. */
export function canManagePlaylist(role: PlaylistRole | null): boolean {
  return role === 'owner';
}
