#!/usr/bin/env node
/**
 * Generate admin DTO types from the real schema + bulk whitelist.
 *
 * Sources:
 *   - apps/api/prisma/schema.prisma  (models Track, Approval)
 *   - apps/api/src/bulk.ts           (PATCH_VALIDATORS keys, MAX_BULK_IDS)
 *
 * Run `node scripts/generate-admin-dto.mjs` after changing either file.
 * `--check` verifies the checked-in output is fresh (CI gate).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCHEMA = path.join(ROOT, 'apps/api/prisma/schema.prisma');
const BULK = path.join(ROOT, 'apps/api/src/bulk.ts');
const OUT = path.join(ROOT, 'apps/web/app/admin/admin-dto.generated.ts');
const CHECK = process.argv.includes('--check');

const schemaText = fs.readFileSync(SCHEMA, 'utf8');
const bulkText = fs.readFileSync(BULK, 'utf8');

function parseModel(name) {
  const re = new RegExp(`model\\s+${name}\\s*\\{([\\s\\S]*?)\\n\\}`, 'm');
  const match = re.exec(schemaText);
  if (!match) throw new Error(`model ${name} not found in schema.prisma`);
  const fields = [];
  for (const raw of match[1].split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('//') || line.startsWith('@@')) continue;
    const fm = /^([A-Za-z_][A-Za-z0-9_]*)\s+([A-Za-z_][A-Za-z0-9_]*)(\[\])?(\?)?/.exec(line);
    if (!fm) continue;
    const [, field, type, isArray, optional] = fm;
    // Relation fields reference another model by name; scalar columns are the
    // DTO surface (they have scalar type names or String[]/Json/etc.).
    const scalarTypes = new Set(['String', 'Int', 'BigInt', 'Float', 'Decimal', 'Boolean', 'DateTime', 'Json', 'Bytes']);
    if (!scalarTypes.has(type)) continue;
    fields.push({ field, type, isArray: Boolean(isArray), optional: Boolean(optional) });
  }
  return fields;
}

function tsType(type, isArray, optional) {
  const base = {
    String: 'string', Int: 'number', BigInt: 'number', Float: 'number', Decimal: 'number',
    Boolean: 'boolean', DateTime: 'string', Json: 'unknown', Bytes: 'string',
  }[type] ?? 'unknown';
  const withArray = isArray ? `Array<${base}>` : base;
  return optional ? `${withArray} | null` : withArray;
}

function emitInterface(name, doc, fields) {
  const lines = [`/** ${doc} */`, `export interface ${name} {`];
  for (const f of fields) lines.push(`  ${f.field}: ${tsType(f.type, f.isArray, f.optional)};`);
  lines.push('}', '');
  return lines.join('\n');
}

const trackFields = parseModel('Track');
const approvalFields = parseModel('Approval');

// PATCH_VALIDATORS is the authoritative bulk whitelist.
const patchBlock = /const PATCH_VALIDATORS[^=]*=\s*\{([\s\S]*?)\n\};/.exec(bulkText);
if (!patchBlock) throw new Error('PATCH_VALIDATORS not found in bulk.ts');
const patchFields = [];
for (const raw of patchBlock[1].split('\n')) {
  const m = /^\s{2}([A-Za-z_][A-Za-z0-9_]*)\s*:\s*([A-Za-z_][A-Za-z0-9_]*)/.exec(raw);
  if (!m) continue;
  const [, key, validator] = m;
  const type = validator === 'bool' ? 'boolean'
    : validator === 'nullableText' || validator === 'httpUrlOrNull' || validator === 'releaseYear' ? 'string | number | null'
      : validator === 'artistId' || validator === 'coverUrl' ? 'string | null'
        : validator === 'integerIn' || validator === 'numberIn' || validator === 'gainDb' || validator === 'peak' ? 'number | null'
          : validator === 'trimmed' ? 'string'
            : 'unknown';
  patchFields.push(`  ${key}?: ${type};`);
}
const maxIds = /export const MAX_BULK_IDS\s*=\s*(\d+)/.exec(bulkText)?.[1] ?? '200';

const out = `/**
 * GENERATED FILE — DO NOT EDIT BY HAND.
 * Regenerate with: node scripts/generate-admin-dto.mjs
 * Sources: apps/api/prisma/schema.prisma (Track, Approval), apps/api/src/bulk.ts
 */

${emitInterface('AdminTrackDto', 'Track scalar fields as exposed by admin routes.', trackFields)}${emitInterface('AdminApprovalDto', 'Two-person approval row.', approvalFields)}/** Whitelisted scalar fields accepted by POST /api/v1/admin/tracks/bulk. */
export interface AdminBulkPatchDto {
${patchFields.join('\n')}
}

/** POST /api/v1/admin/tracks/bulk request body. */
export interface AdminBulkPatchRequest {
  ids: string[];
  patch: AdminBulkPatchDto;
}

/** POST /api/v1/admin/tracks/bulk/delete request body / plan. */
export interface AdminBulkDeletePlan {
  ids: string[];
}

export const ADMIN_BULK_MAX_IDS = ${maxIds} as const;
`;

if (CHECK) {
  const current = fs.existsSync(OUT) ? fs.readFileSync(OUT, 'utf8') : '';
  if (current !== out) {
    console.error('admin-dto FAILED — generated DTO is stale; run npm run generate:admin-dto');
    process.exit(1);
  }
  console.log(`admin-dto OK — ${trackFields.length} Track fields, ${approvalFields.length} Approval fields, ${patchFields.length} bulk patch fields are fresh.`);
} else {
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, out);
  console.log(`Wrote ${path.relative(ROOT, OUT)} (${trackFields.length} Track, ${approvalFields.length} Approval, ${patchFields.length} bulk fields).`);
}
