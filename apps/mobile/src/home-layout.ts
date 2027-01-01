export const homeLayoutSections = [
  'forYou',
  'latest',
  'continue',
  'albums',
  'artists',
  'playlists',
  'recent',
  'moods',
] as const;

export type HomeLayoutSection = typeof homeLayoutSections[number];
export type HomeLayout = { hidden: HomeLayoutSection[] };

export function defaultHomeLayout(): HomeLayout {
  return { hidden: [] };
}

/** Accept only known section ids; ignore malformed or stale stored data. */
export function parseHomeLayout(raw: string | null): HomeLayout {
  if (!raw) return defaultHomeLayout();
  try {
    const value: unknown = JSON.parse(raw);
    if (!value || typeof value !== 'object' || !Array.isArray((value as { hidden?: unknown }).hidden)) {
      return defaultHomeLayout();
    }
    const hidden = [...new Set(
      (value as { hidden: unknown[] }).hidden.filter(
        (id): id is HomeLayoutSection =>
          typeof id === 'string' && (homeLayoutSections as readonly string[]).includes(id),
      ),
    )];
    return { hidden };
  } catch {
    return defaultHomeLayout();
  }
}

export function toggleHomeSection(layout: HomeLayout, id: HomeLayoutSection): HomeLayout {
  return {
    hidden: layout.hidden.includes(id)
      ? layout.hidden.filter(section => section !== id)
      : [...layout.hidden, id],
  };
}
