export type PodcastQueueEpisode = { id: string; playable?: boolean };
export type PodcastQueueTrack = { id: string; streamUrl?: string | null };

/**
 * Keep the queue contract stricter than the row contract: an internal stream
 * path is not proof that an episode passed its own probe. The API's explicit
 * playable=false must win, and empty paths are never handed to the engine.
 */
export function selectPlayablePodcastEpisodes<E extends PodcastQueueEpisode, T extends PodcastQueueTrack>(
  episodes: E[],
  tracks: T[],
): Array<{ episode: E; track: T }> {
  const byId = new Map(tracks.map((track) => [track.id, track]));
  return episodes.flatMap((episode) => {
    if (episode.playable === false) return [];
    const track = byId.get(`pod-${episode.id}`);
    return track?.streamUrl ? [{ episode, track }] : [];
  });
}
