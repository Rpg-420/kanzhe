export function normalizeToneText(value) {
  return value
    .replace(/\u0654/g, '')
    .replace(/[\u200c\u200d]/g, '')
    .replace(/[يى]/g, 'ی')
    .replace(/ك/g, 'ک')
    .replace(/[آ]/g, 'ا')
    .replace(/\s+/g, ' ');
}

function isWordChar(value) {
  return /[\p{L}\p{N}\p{M}_]/u.test(value);
}

/** Match a phrase only when it is not embedded inside a larger Persian word. */
export function containsTonePhrase(line, phrase) {
  let from = 0;
  while (from <= line.length - phrase.length) {
    const at = line.indexOf(phrase, from);
    if (at < 0) return false;
    const before = at === 0 ? '' : line[at - 1];
    const after = at + phrase.length >= line.length ? '' : line[at + phrase.length];
    if ((!before || !isWordChar(before)) && (!after || !isWordChar(after))) return true;
    from = at + phrase.length;
  }
  return false;
}
