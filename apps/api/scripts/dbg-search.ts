import { normalizeFa, skeleton } from '../src/lib/search-core';

const a = normalizeFa('ماکان بند');
const qn = normalizeFa('ماکان');
console.log(JSON.stringify({ a, qn, includes: a.includes(qn), sk: skeleton('ماکان'), cs: skeleton('ماکان بند') }));
