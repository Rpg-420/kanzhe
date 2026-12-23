export class LatestRequest {
  private generation = 0;
  begin(): number { return ++this.generation; }
  isCurrent(generation: number): boolean { return generation === this.generation; }
}

export type CrawlMode = 'artist' | 'genre' | 'channel' | 'spotify' | 'telegram';
interface CrawlerState { query: string; mode: CrawlMode; page: number; lang: string; sources: string[] }
export function crawlerRequest(state: CrawlerState, overrides: Partial<CrawlerState> = {}) {
  const next = { ...state, ...overrides };
  const query = next.query.trim();
  return {
    mode: next.mode === 'channel' && !/^https?:\/\//i.test(query) ? 'search' : next.mode,
    query,
    sources: next.mode === 'channel' ? ['youtube_music'] : next.mode === 'spotify' ? ['spotify'] : next.mode === 'telegram' ? ['telegram'] : [...next.sources],
    limit: 120,
    page: next.mode === 'genre' ? next.page : 1,
    lang: next.mode === 'genre' ? next.lang : undefined,
  };
}

export function selectedResultIds(selected: ReadonlySet<string>, rows: ReadonlyArray<{ id: string }>): string[] {
  return rows.filter((row) => selected.has(row.id)).map((row) => row.id);
}
