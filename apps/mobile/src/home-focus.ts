export const homeSources = ['radio', 'latest', 'recent', 'liked'] as const;
export type HomeSource = typeof homeSources[number];

/** Never overwrite the saved choice just because a shelf has not loaded yet. */
export function homeFocus(saved: string | null, available: Record<HomeSource, boolean>): HomeSource | null {
  return homeSources.find(key => key === saved && available[key])
    ?? homeSources.find(key => available[key]) ?? null;
}
