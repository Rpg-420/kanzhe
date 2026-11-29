#!/usr/bin/env node
/**
 * Persian microcopy gate driven by the vendored `lahne-man` skill
 * (https://github.com/RezaEsmailGol/lahne-man, MIT — SKILL.md + LICENSE +
 * NOTICE under .opencode/skills/lahne-man/).
 *
 * It checks the shipped Persian catalog for the skill's machine-cliché
 * patterns. This is a detection pass, not a rewrite: it never claims to know
 * whether a human or a model wrote a string, and the skill's own rules about
 * preserving the author's voice apply to any fix.
 */
import fs from 'node:fs';

const CATALOG = 'packages/core/src/messages.ts';
const source = fs.readFileSync(CATALOG, 'utf8');

// A representative subset of the exact phrases listed in lahne-man/SKILL.md.
// Keep this list in sync when the upstream skill changes.
const PATTERNS = [
  'در دنیای امروز', 'در عصر حاضر', 'امروزه بیش از هر زمان', 'با پیشرفت روزافزون',
  'همانطور که میدانید', 'لازم به ذکر است', 'شایان ذکر است', 'گفتنی است',
  'ناگفته نماند', 'در واقع', 'به طور کلی', 'اساساً', 'طبیعتاً', 'قطعاً',
  'بدون شک', 'به نوعی', 'به عبارتی', 'در حقیقت', 'نکته مهم این است',
  'انقلابی', 'تحولآفرین', 'بینظیر', 'بیسابقه', 'فوقالعاده', 'قدرتمند',
  'جامع', 'هوشمند', 'نوآورانه', 'پیشرفته', 'حرفهای', 'کارآمد', 'مؤثر',
  'منحصربهفرد', 'نقطه عطف', 'نقش بسزایی', 'میباشد', 'میگردد',
  'به منظور', 'در راستای', 'مورد بررسی قرار گرفت', 'همین امروز قدم اول',
  'آمادهای آینده را تجربه', 'با ما همراه شوید',
];

// ZWNJ / Arabic yeh / Arabic keh variants must not hide a cliché.
const normalize = (value) => value
  .replace(/[\u200c\u200d]/g, '')
  .replace(/[يى]/g, 'ی')
  .replace(/ك/g, 'ک')
  .replace(/[آ]/g, 'ا')
  .replace(/\s+/g, ' ');

const lines = source.split('\n');
const hits = [];
for (let i = 0; i < lines.length; i += 1) {
  const line = normalize(lines[i]);
  for (const phrase of PATTERNS) {
    if (line.includes(normalize(phrase))) {
      hits.push({ line: i + 1, phrase, excerpt: lines[i].trim().slice(0, 100) });
      break;
    }
  }
}

if (hits.length === 0) {
  process.stdout.write(`lahne-man — no machine-cliché pattern in ${CATALOG} (${PATTERNS.length} patterns checked)\n`);
  process.exit(0);
}
for (const hit of hits) {
  process.stdout.write(`${CATALOG}:${hit.line}\t${hit.phrase}\t${hit.excerpt}\n`);
}
process.stdout.write(`${hits.length} cliché hit(s) — review with the lahne-man skill before changing tone.\n`);
process.exit(1);
