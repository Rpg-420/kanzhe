/** Absent public lyrics are not an instruction to delete persisted content. */
export function lyricsPatch(value: string, edited: boolean): { syncedLyrics?: string | null } {
  return edited ? { syncedLyrics: value.trim() || null } : {};
}
