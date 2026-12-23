import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseTelegramChannelHtml } from './telegram-crawler';

test('posts in a long Telegram channel have different stable identities', () => {
  const channel = 'LongChannelNameFixture';
  const html = [101, 102].map((id) => `<div class="tgme_widget_message_wrap" data-post="${channel}/${id}"><div class="tgme_widget_message_document_title">Artist - Song ${id}.mp3</div><a href="https://cdn.example.test/${id}.mp3">audio</a></div>`).join('');
  const result = parseTelegramChannelHtml(html, channel);
  assert.equal(result.tracks.length, 2);
  assert.notEqual(result.tracks[0].id, result.tracks[1].id);
  assert.deepEqual(parseTelegramChannelHtml(html, channel).tracks.map((r) => r.id), result.tracks.map((r) => r.id));
});
