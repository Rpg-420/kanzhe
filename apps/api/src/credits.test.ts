import { test } from 'node:test';
import assert from 'node:assert/strict';
import { splitCreditLine, isMultiCredit } from './credits';

const names = (credit: string) => splitCreditLine(credit).map((part) => part.name);

test('credit splitting handles commas, Persian comma, slash, "و", x, feat and ft', () => {
  const cases: Array<[string, string[]]> = [
    ['A, B', ['A', 'B']],
    ['A، B', ['A', 'B']],
    ['A / B', ['A', 'B']],
    ['A و B', ['A', 'B']],
    ['A و B و C', ['A', 'B', 'C']],
    ['A x B', ['A', 'B']],
    ['A feat B', ['A', 'B']],
    ['A feat. B', ['A', 'B']],
    ['A ft. B', ['A', 'B']],
    ['A & B', ['A', 'B']],
  ];
  for (const [input, expected] of cases) {
    assert.deepEqual(names(input), expected, input);
    assert.equal(isMultiCredit(input), true, input);
  }
});

test('standalone Persian "و" and x inside a name are not split', () => {
  assert.deepEqual(names('موسیقی'), ['موسیقی']);
  assert.deepEqual(names('Xaniar'), ['Xaniar']);
  assert.equal(isMultiCredit('موسیقی'), false);
  assert.equal(isMultiCredit('Xaniar'), false);
});

test('first credit is primary and the rest are featured with increasing positions', () => {
  const parts = splitCreditLine('Sina Alam, Homayoun Nasiri & Afshin Babaei');
  assert.deepEqual(parts.map((part) => part.name), ['Sina Alam', 'Homayoun Nasiri', 'Afshin Babaei']);
  assert.deepEqual(parts.map((part) => part.role), ['primary', 'featured', 'featured']);
  assert.deepEqual(parts.map((part) => part.position), [0, 1, 2]);
});
