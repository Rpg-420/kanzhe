# @jamiomusic/api-types

TypeScript client types generated from the Jamio Music API's own OpenAPI
document (`/openapi.json`). No runtime code, no dependencies — the package is a
single `src/index.ts` of `export interface` / `export type` declarations.

## Generate

Start the API, then run the generator from the repository root (Node >= 22,
Node stdlib only — no `npm install` needed):

```bash
npm run dev:api                 # in another terminal: serves :4001
node scripts/generate-api-types.mjs
```

The script fetches `${API_URL}/openapi.json` (default `API_URL=http://localhost:4001`)
and **overwrites** `packages/api-types/src/index.ts`. Failures are explicit: an
unreachable API, a non-2xx status, invalid JSON, or a document without `paths`
all exit with an error and leave the checked-in file untouched.

```bash
API_URL=https://api.example.com node scripts/generate-api-types.mjs
```

`packages/api-types/src/index.ts` is checked in as a **minimal fallback** so
`tsc --noEmit` (and the rest of the workspace) still works without a running
server. Its header marks it generated; running the command above replaces it
with the full live set. Treat regenerated output like generated code: review
the diff, don't hand-edit it.

## Import from a client

The package name is `@jamiomusic/api-types`; `main` and `types` both point at
`src/index.ts`, so it works with the workspace's existing
`moduleResolution: "Bundler"` TypeScript setup:

```ts
import type {
  PostApiV1AuthLoginRequestBody,
  GetApiV1TracksQuery,
  GetApiV1TracksIdPathParams,
} from '@jamiomusic/api-types';

const body: PostApiV1AuthLoginRequestBody = { email: 'a@b.c', password: 'secret' };
const query: GetApiV1TracksQuery = { q: 'حافظ', limit: 20 };
```

`fetch`-based clients can use the interfaces as their request/response generics:

```ts
const res = await fetch('/api/v1/tracks?' + new URLSearchParams(query as Record<string, string>));
const data = (await res.json()) as GetApiV1HealthResponse; // use the matching response type
```

## Naming convention

Declarations are named from the HTTP method and route:

| Source in OpenAPI | Declaration |
| --- | --- |
| `components.schemas.Foo` | `Foo` |
| `POST /api/v1/auth/login` request body | `PostApiV1AuthLoginRequestBody` |
| `GET /api/v1/tracks` query params | `GetApiV1TracksQuery` |
| `GET /api/v1/tracks/{id}` path params | `GetApiV1TracksIdPathParams` |
| header / cookie params | `...Headers` / `...Cookies` |
| `GET /x` response `200` (when declared) | `GetX200Response` |

Path-level and operation-level parameters are merged (operation wins on
`in`+`name`). Duplicate names get a numeric suffix so generation is
deterministic.

## What the generator covers

- `components.schemas` (all named schemas, including recursive `$ref`s between
  them), and local `#/components/parameters` references.
- Every operation's request body (prefers `application/json`), grouped query /
  path / header / cookie parameters, and any response body with a declared
  `content` schema (all status codes plus `default`).
- JSON Schema constructs: objects (required vs optional properties,
  `additionalProperties`), arrays, `enum` / `const` literal unions, `oneOf` /
  `anyOf` / `allOf`, `type` arrays, `nullable`, numeric/string/boolean/null
  primitives, `binary` and other formats as `string`, and `$ref`.
- `description` text becomes JSDoc comments. Constraints that aren't types
  (`minLength`, `maximum`, `pattern`, ...) are intentionally not encoded.

## What it skips

- Response bodies without a schema. The current API declares response
  descriptions but **no** response schemas, so at present only request bodies
  and parameters are emitted; add `response` schemas to the routes to get
  response interfaces automatically.
- Media types other than `application/json` when JSON is available (otherwise
  the first media type with a schema is used), external/remote `$ref`s and
  unknown reference targets (typed as `unknown`), plus `webhooks`, `callbacks`,
  links and security schemes.

## Verify

```bash
npx tsc --noEmit -p packages/api-types/tsconfig.json
npx eslint packages/api-types scripts/generate-api-types.mjs
```
