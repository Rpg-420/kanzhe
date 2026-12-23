import { test } from 'node:test';
import assert from 'node:assert/strict';
import { crawlerRequest, LatestRequest, selectedResultIds } from './request-state';

test('crawler snapshots explicit next page/language instead of stale render state', () => {
  const current = { query: 'pop', mode: 'genre' as const, page: 1, lang: 'fa', sources: ['spotify'] };
  const next = crawlerRequest(current, { page: 2, lang: 'en', query: 'Persian Pop' });
  assert.equal(next.page, 2);
  assert.equal(next.lang, 'en');
  assert.equal(next.query, 'Persian Pop');
  assert.equal(current.page, 1);
  assert.deepEqual(crawlerRequest({ ...current, mode: 'channel', query: 'artist' }).sources, ['youtube_music']);
});

test('only the newest request may commit results', async () => {
  const latest = new LatestRequest();
  let release: () => void = () => {};
  const slow = new Promise<void>((resolve) => { release = resolve; });
  const first = latest.begin();
  let value = '';
  const old = slow.then(() => { if (latest.isCurrent(first)) value = 'old'; });
  const second = latest.begin();
  if (latest.isCurrent(second)) value = 'new';
  release();
  await old;
  assert.equal(value, 'new');
});

test('bulk targets never include hidden filtered or obsolete selected rows', () => {
  assert.deepEqual(selectedResultIds(new Set(['old', 'a', 'b']), [{ id: 'b' }]), ['b']);
});
