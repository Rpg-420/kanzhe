import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizePersianName, classifyVersion } from './persian-identity';

test('normalizePersianName folds Arabic yeh/kaf, ZWNJ, digits and case', () => {
  assert.equal(normalizePersianName('محسن يگانه'), normalizePersianName('محسن یگانه'));
  assert.equal(normalizePersianName('محسن‌یگانه'), normalizePersianName('محسن یگانه'));
  assert.equal(normalizePersianName('Mohsen  Yeganeh'), 'mohsen yeganeh');
  assert.equal(normalizePersianName('سال ۱۴۰۵'), 'سال 1405');
  assert.equal(normalizePersianName('كورش يوسفي'), normalizePersianName('کورش یوسفی'));
});

test('classifyVersion extracts version kind, base title and featured artists', () => {
  assert.deepEqual(classifyVersion('Nafas (Remix)'), { baseTitle: 'Nafas', versionKind: 'remix', featured: [] });
  assert.deepEqual(classifyVersion('Ebi - Asal (Live)'), { baseTitle: 'Ebi - Asal', versionKind: 'live', featured: [] });
  const f = classifyVersion('Setareh (feat. Sogand)');
  assert.equal(f.versionKind, 'original');
  assert.equal(f.baseTitle, 'Setareh');
  assert.deepEqual(f.featured, ['Sogand']);
  assert.equal(classifyVersion('آهنگ زیبا - ریمیکس').versionKind, 'remix');
  assert.equal(classifyVersion('Delnavaz (Acoustic)').baseTitle, 'Delnavaz');
  assert.equal(classifyVersion('Test (Demo)').versionKind, 'demo');
});

test('base title grouping ignores remix/live suffix differences', () => {
  const a = classifyVersion('Gheseh Eshgh - Remix');
  const b = classifyVersion('Gheseh Eshgh (Live)');
  assert.equal(normalizePersianName(a.baseTitle), normalizePersianName(b.baseTitle));
});
