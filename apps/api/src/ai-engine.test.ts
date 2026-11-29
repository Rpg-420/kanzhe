import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parsePromptIntent, generatePersianDjSpeech } from './ai-engine';

test('parsePromptIntent detects workout mood', () => {
  const analysis = parsePromptIntent('آهنگ‌های پر انرژی برای ورزش و تمرین در باشگاه');
  assert.equal(analysis.mood, 'workout');
  assert.ok(analysis.suggestedTitle.includes('باشگاه'));
});

test('parsePromptIntent detects traditional genre and calm mood', () => {
  const analysis = parsePromptIntent('چند تا ترک سنتی اصیل و آرامش بخش برای مطالعه');
  assert.equal(analysis.genre, 'سنتی');
  assert.equal(analysis.mood, 'calm');
});

test('parsePromptIntent detects nostalgic mood and classic era', () => {
  const analysis = parsePromptIntent('آهنگ‌های خاطره انگیز و قدیمی دهه ۶۰ و ۷۰');
  assert.equal(analysis.mood, 'nostalgic');
  assert.equal(analysis.isClassicEra, true);
});

test('generatePersianDjSpeech formats natural DJ commentary with track transition', () => {
  const intro = generatePersianDjSpeech({
    currentTrackTitle: 'کویر',
    currentArtist: 'محسن یگانه',
    nextTrackTitle: 'عاشقانه',
    nextArtist: 'فرزاد فرزین',
    timeOfDay: 'evening',
    mood: 'happy',
  });

  assert.equal(intro.energyLevel, 'high');
  assert.ok(intro.script.includes('محسن یگانه'));
  assert.ok(intro.script.includes('فرزاد فرزین'));
  assert.ok(intro.script.includes('غروب'));
  assert.ok(intro.estimatedDurationSec >= 4);
});

test('generatePersianDjSpeech handles single upcoming track gracefully', () => {
  const intro = generatePersianDjSpeech({
    nextTrackTitle: 'بهت قول میدم',
    nextArtist: 'محسن یگانه',
    timeOfDay: 'morning',
  });

  assert.ok(intro.script.includes('صبح'));
  assert.ok(intro.script.includes('بهت قول میدم'));
  assert.ok(intro.estimatedDurationSec >= 4);
});
