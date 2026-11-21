# API versioning & deprecation

All public endpoints live under `/api/v1`. Versioning is in the **path**, not in
headers, so a URL can be copied into a browser, a curl example or a bot without
extra negotiation.

## Compatibility contract within v1

- Additive changes (new fields, new optional query parameters, new endpoints)
  are not breaking and ship inside v1.
- Removing a field, renaming a parameter, changing a status code, or making an
  optional input required **is** breaking and waits for `/api/v2`.
- Error bodies keep the shape `{ error: string }`; admin mutations may add
  fields but never reinterpret `error`.
- Authentication never travels in a URL: sessions use `Authorization: Bearer`,
  bots use `x-api-key`, and WebSocket rooms authenticate with the first message.

## Deprecation policy

1. Mark the old behaviour deprecated in the OpenAPI description and in
   `CHANGELOG.md`, with a replacement and an end-of-support window of at least
   90 days.
2. Keep both behaviours working for the whole window. Do not remove a route
   silently because "no clients use it" — private self-hosted clients cannot be
   inventoried.
3. Announce the removal in the release notes for the version that introduces it.
4. Only then delete the old path/field.

## Client examples

Runnable `curl`, Node and Python examples live in [`examples/`](../examples/README.md).
They call only endpoints that exist in this tree; copy them rather than guessing
a route. Generated OpenAPI JSON is available from a running API at
`/openapi.json` (Swagger UI at `/docs`, disabled by default in production).

For typed clients, run `npm run generate:api-types` with a running API. It writes
`packages/api-types/src/index.ts` from `/openapi.json`; the checked-in fallback
keeps typechecks working offline.
