#!/usr/bin/env node
/**
 * Generate TypeScript client types from the live Radio Kanzhe OpenAPI document.
 *
 * Dependency-free: Node stdlib only (fetch, fs, path, url). Reads
 * `${API_URL}/openapi.json` (API_URL defaults to http://localhost:4001) and
 * overwrites packages/api-types/src/index.ts with a single, self-contained
 * module of `export interface` / `export type` declarations.
 *
 * Run: node scripts/generate-api-types.mjs
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const API_URL = process.env.API_URL ?? 'http://localhost:4001';
const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const OUTPUT_FILE = path.resolve(SCRIPT_DIR, '..', 'packages', 'api-types', 'src', 'index.ts');
const FETCH_TIMEOUT_MS = 10_000;

const METHOD_ORDER = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'];
const PARAM_SUFFIX = { query: 'Query', path: 'PathParams', header: 'Headers', cookie: 'Cookies' };
const MAX_DEPTH = 20;

/** @typedef {{ typesByName: Map<string, string>, doc: object }} Context */

// ── small helpers ─────────────────────────────────────────────────────────

function openApiUrl() {
  // @fastify/swagger publishes the document through swagger-ui's route prefix;
  // `/openapi.json` was never registered (404), so this script could not run.
  return `${API_URL.replace(/\/+$/, '')}/docs/json`;
}

async function fetchDocument() {
  const url = openApiUrl();
  let response;
  try {
    response = await fetch(url, {
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
  } catch (err) {
    throw new Error(`Could not reach ${url}: ${err instanceof Error ? err.message : String(err)}\n` +
      'Start the API first (npm run dev:api), or point API_URL at a running instance.');
  }
  if (!response.ok) {
    throw new Error(`GET ${url} returned HTTP ${response.status} ${response.statusText}`);
  }
  const text = await response.text();
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`GET ${url} did not return valid JSON (first 120 chars: ${text.slice(0, 120)})`);
  }
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function pascalCase(input) {
  const parts = String(input).split(/[^A-Za-z0-9]+/).filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1));
  const joined = parts.join('') || 'Anonymous';
  return /^[0-9]/.test(joined) ? `N${joined}` : joined;
}

function propertyKey(name) {
  return /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(name) ? name : JSON.stringify(name);
}

function docComment(text, indent = '') {
  if (typeof text !== 'string' || !text.trim()) return '';
  const clean = text.replace(/\r?\n/g, ' ').replace(/\*\//g, '* /').trim();
  return `${indent}/** ${clean} */`;
}

/** Deterministically disambiguate generated declaration names. */
function makeNamer() {
  const used = new Set();
  return (base) => {
    let name = base;
    let n = 2;
    while (used.has(name)) name = `${base}${n++}`;
    used.add(name);
    return name;
  };
}

function union(parts) {
  const unique = [...new Set(parts)];
  return unique.length === 1 ? unique[0] : unique.join(' | ');
}

// ── JSON Schema → TypeScript ──────────────────────────────────────────────

/** Lines for an object schema's members, indented one level from `indent`. */
function objectMembers(schema, indent, ctx, depth) {
  const lines = [];
  const props = isRecord(schema.properties) ? schema.properties : {};
  const required = Array.isArray(schema.required) ? schema.required : [];
  for (const [key, prop] of Object.entries(props)) {
    const comment = docComment(isRecord(prop) ? prop.description : undefined, indent);
    if (comment) lines.push(comment);
    const optional = required.includes(key) ? '' : '?';
    const type = tsType(prop, ctx, depth + 1).replace(/\n/g, `\n${indent}`);
    lines.push(`${indent}${propertyKey(key)}${optional}: ${type};`);
  }
  const extra = schema.additionalProperties;
  if (extra === true) {
    lines.push(`${indent}[key: string]: unknown;`);
  } else if (isRecord(extra)) {
    // A typed index signature must accept every declared property; `unknown`
    // is always assignable, so use the precise type only for property-less maps.
    const value = Object.keys(props).length === 0 ? tsType(extra, ctx, depth + 1) : 'unknown';
    lines.push(`${indent}[key: string]: ${value};`);
  }
  return lines;
}

function objectShape(schema) {
  return schema.type === 'object'
    || (schema.type === undefined && (isRecord(schema.properties) || schema.additionalProperties !== undefined));
}

/** Render an inline object type; used for nested, unnamed schemas. */
function inlineObject(schema, indent, ctx, depth) {
  const lines = objectMembers(schema, `${indent}  `, ctx, depth);
  return lines.length ? `{\n${lines.join('\n')}\n${indent}}` : 'Record<string, unknown>';
}

function resolveRef(ref, ctx) {
  if (typeof ref !== 'string') return null;
  const schemaRef = /^#\/components\/schemas\/(.+)$/.exec(ref);
  if (schemaRef) {
    const name = decodeURIComponent(schemaRef[1].replace(/~1/g, '/').replace(/~0/g, '~'));
    return ctx.typesByName.get(name) ?? null;
  }
  const paramRef = /^#\/components\/parameters\/(.+)$/.exec(ref);
  if (paramRef) {
    const name = decodeURIComponent(paramRef[1].replace(/~1/g, '/').replace(/~0/g, '~'));
    const params = ctx.doc?.components?.parameters;
    const param = isRecord(params) ? params[name] : undefined;
    if (isRecord(param)) return tsType(param.schema ?? {}, ctx, 1);
  }
  return null; // external / unsupported $ref — skipped, typed as unknown
}

function tsType(schema, ctx, depth = 0) {
  if (!isRecord(schema) || depth > MAX_DEPTH) return 'unknown';

  if (typeof schema.$ref === 'string') return resolveRef(schema.$ref, ctx) ?? 'unknown';

  if (Object.hasOwn(schema, 'const')) {
    return JSON.stringify(schema.const);
  }
  if (Array.isArray(schema.enum) && schema.enum.length > 0
      && schema.enum.every((v) => v === null || ['string', 'number', 'boolean'].includes(typeof v))) {
    return union(schema.enum.map((v) => (v === null ? 'null' : JSON.stringify(v))));
  }

  const variants = schema.allOf ?? schema.oneOf ?? schema.anyOf;
  if (Array.isArray(variants) && variants.length > 0) {
    const parts = variants.map((v) => tsType(v, ctx, depth + 1));
    const joined = parts.length > 1 ? `(${parts.join(schema.allOf ? ' & ' : ' | ')})` : parts[0];
    return schema.nullable && joined !== 'null' ? `${joined} | null` : joined;
  }

  let base;
  if (Array.isArray(schema.type)) {
    base = union(schema.type.map((t) => tsType({ ...schema, type: t }, ctx, depth + 1)));
  } else {
    switch (schema.type) {
      case 'string': base = 'string'; break;
      case 'integer':
      case 'number': base = 'number'; break;
      case 'boolean': base = 'boolean'; break;
      case 'null': base = 'null'; break;
      case 'array': {
        const item = tsType(schema.items ?? {}, ctx, depth + 1);
        base = /[|&{}]/.test(item) ? `Array<${item}>` : `${item}[]`;
        break;
      }
      case 'object': base = inlineObject(schema, '', ctx, depth); break;
      default: base = objectShape(schema) ? inlineObject(schema, '', ctx, depth) : 'unknown';
    }
  }
  return schema.nullable && base !== 'null' && base !== 'unknown' ? `${base} | null` : base;
}

/** Emit one declaration. Object shapes become interfaces; aliases become types. */
function emitDeclaration(lines, name, schema, ctx, note) {
  const comment = docComment(note);
  if (comment) lines.push(comment);
  if (objectShape(schema) && !schema.enum && !schema.allOf && !schema.oneOf && !schema.anyOf && !schema.$ref) {
    const members = objectMembers(schema, '  ', ctx, 0);
    if (members.length === 0) {
      lines.push(`export type ${name} = Record<string, unknown>;`);
    } else {
      lines.push(`export interface ${name} {`);
      lines.push(...members);
      lines.push('}');
    }
  } else {
    lines.push(`export type ${name} = ${tsType(schema, ctx)};`);
  }
  lines.push('');
}

// ── document walk ─────────────────────────────────────────────────────────

function mediaSchema(content) {
  if (!isRecord(content)) return null;
  const keys = Object.keys(content);
  if (keys.length === 0) return null;
  const preferred = keys.includes('application/json') ? 'application/json' : keys[0];
  const schema = content[preferred]?.schema;
  return isRecord(schema) ? schema : null;
}

function collectParameters(operation, item, ctx) {
  const merged = new Map();
  for (const raw of [...(item.parameters ?? []), ...(operation.parameters ?? [])]) {
    let param = raw;
    if (isRecord(raw) && typeof raw.$ref === 'string') {
      const name = raw.$ref.replace(/^#\/components\/parameters\//, '');
      param = ctx.params.get(name);
    }
    if (!isRecord(param) || typeof param.name !== 'string') continue;
    merged.set(`${param.in ?? 'query'}:${param.name}`, param);
  }
  return [...merged.values()];
}

function generate(doc) {
  const lines = [];
  const uniqueName = makeNamer();
  const ctx = {
    typesByName: new Map(),
    params: new Map(
      Object.entries(isRecord(doc.components?.parameters) ? doc.components.parameters : {}),
    ),
    doc,
  };

  const info = doc.info ?? {};
  lines.push('/**');
  lines.push(' * GENERATED FILE — DO NOT EDIT BY HAND.');
  lines.push(' * Produced by `node scripts/generate-api-types.mjs` from the running API\'s');
  lines.push(` * /openapi.json endpoint (${openApiUrl()}).`);
  lines.push(` * API: ${typeof info.title === 'string' ? info.title : 'unknown API'}${typeof info.version === 'string' ? ` v${info.version}` : ''}`);
  lines.push(' * Regenerate with: node scripts/generate-api-types.mjs');
  lines.push(' * A minimal fallback is checked in so typechecks pass with no server running.');
  lines.push(' */');
  lines.push('');

  // Named component schemas first, so every $ref can resolve to a stable name.
  const schemas = isRecord(doc.components?.schemas) ? doc.components.schemas : {};
  const schemaEntries = Object.entries(schemas).sort(([a], [b]) => a.localeCompare(b));
  if (schemaEntries.length > 0) lines.push('// ── components.schemas ────────────────────────────────────────────────', '');
  for (const [schemaName] of schemaEntries) {
    ctx.typesByName.set(schemaName, uniqueName(pascalCase(schemaName)));
  }
  for (const [schemaName, schema] of schemaEntries) {
    emitDeclaration(lines, ctx.typesByName.get(schemaName), schema, ctx, `Schema: ${schemaName}`);
  }

  const paths = isRecord(doc.paths) ? doc.paths : {};
  for (const route of Object.keys(paths).sort()) {
    const item = paths[route];
    if (!isRecord(item)) continue;
    const methods = Object.keys(item).filter((m) => METHOD_ORDER.includes(m))
      .sort((a, b) => METHOD_ORDER.indexOf(a) - METHOD_ORDER.indexOf(b));
    for (const method of methods) {
      const operation = item[method];
      if (!isRecord(operation)) continue;
      const prefix = pascalCase(`${method}-${route}`);
      const label = `${method.toUpperCase()} ${route}`;

      const requestSchema = mediaSchema(operation.requestBody?.content);
      if (requestSchema) {
        emitDeclaration(lines, uniqueName(`${prefix}RequestBody`), requestSchema, ctx, `${label} — request body`);
      }

      const byLocation = new Map();
      for (const param of collectParameters(operation, item, ctx)) {
        const location = typeof param.in === 'string' ? param.in : 'query';
        if (!byLocation.has(location)) byLocation.set(location, { properties: {}, required: [] });
        const group = byLocation.get(location);
        group.properties[param.name] = isRecord(param.schema) ? param.schema : {};
        if (param.required === true) group.required.push(param.name);
      }
      for (const [location, group] of byLocation) {
        const suffix = PARAM_SUFFIX[location] ?? pascalCase(location);
        const synthetic = { type: 'object', properties: group.properties, required: group.required };
        emitDeclaration(lines, uniqueName(`${prefix}${suffix}`), synthetic, ctx, `${label} — ${location} parameters`);
      }

      const responses = isRecord(operation.responses) ? operation.responses : {};
      const statuses = Object.keys(responses).sort((a, b) => {
        if (a === 'default') return 1;
        if (b === 'default') return -1;
        return a.localeCompare(b, 'en', { numeric: true });
      });
      for (const status of statuses) {
        const responseSchema = mediaSchema(responses[status]?.content);
        if (!responseSchema) continue; // skipped: response declares no body schema
        const labelStatus = status === 'default' ? 'Default' : status.replace(/[^A-Za-z0-9]/g, '');
        emitDeclaration(lines, uniqueName(`${prefix}${labelStatus}Response`), responseSchema, ctx,
          `${label} — ${status} response`);
      }
    }
  }

  if (lines[lines.length - 1] === '') lines.pop();
  return `${lines.join('\n')}\n`;
}

// ── main ──────────────────────────────────────────────────────────────────

const doc = await fetchDocument();
if (!isRecord(doc) || !isRecord(doc.paths)) {
  throw new Error(`${openApiUrl()} does not look like an OpenAPI document (missing "paths")`);
}
const output = generate(doc);
fs.mkdirSync(path.dirname(OUTPUT_FILE), { recursive: true });
fs.writeFileSync(OUTPUT_FILE, output, 'utf8');

const count = (output.match(/^export (?:interface|type) /gm) ?? []).length;
console.log(`Wrote ${count} declarations to ${path.relative(process.cwd(), OUTPUT_FILE)}`);
console.log(`Source: ${openApiUrl()}`);
