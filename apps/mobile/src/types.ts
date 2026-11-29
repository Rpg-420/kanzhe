/** Small shared record shapes used by the mobile screens and hooks. */

export type LocalPin = { id: string; title: string; uri: string };

export type Profile = {
  id: string;
  name: string;
  isDefault?: boolean;
  avatarUrl?: string | null;
  kidMode?: boolean;
};

export type Playlist = { id: string; name: string; trackIds?: string[]; coverUrl?: string };

export type RoomSummary = { id: string; title: string; host: string; members: number };

export type CacheEnvelope<T> = { cachedAt: number; data: T };

export type CoverEntry = { uri: string; url: string; cachedAt: number };
