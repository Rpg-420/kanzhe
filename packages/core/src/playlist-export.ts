/**
 * Playlist export — pure builders shared by the API and any future client.
 * Extended M3U is the lingua franca of players (VLC, foobar2000, car units),
 * so a Jamio playlist can leave the app without lock-in.
 */

export interface PlaylistExportEntry {
  title: string;
  artistName: string;
  /** Seconds; 0 when unknown. */
  duration: number;
  streamUrl: string;
}

/** One line per field: a newline in a title must not forge extra M3U entries. */
const oneLine = (s: string): string => s.replace(/[\r\n]+/g, ' ').trim();

/** Extended M3U: `#EXTINF:seconds,Artist - Title` followed by the stream URL. */
export function buildM3U(entries: PlaylistExportEntry[]): string {
  const lines = ['#EXTM3U'];
  for (const entry of entries) {
    const seconds = Number.isFinite(entry.duration) ? Math.max(0, Math.round(entry.duration)) : 0;
    lines.push(`#EXTINF:${seconds},${oneLine(`${entry.artistName} - ${entry.title}`)}`);
    lines.push(oneLine(entry.streamUrl));
  }
  return `${lines.join('\n')}\n`;
}