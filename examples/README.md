# Radio Kanzhe API examples

Small, runnable examples of the **public HTTP API** using an API key in the
`x-api-key` header. Each example performs the same three operations:

1. **Search** — `GET /api/v1/tracks?q=…`
2. **Track detail** — `GET /api/v1/tracks/:id`
3. **Create a playlist** — `POST /api/v1/playlists`

The routes are the real ones in `apps/api/src/routes.ts`; nothing here is
invented. Search and track detail are public reads, but the examples send the
key on every request so the header is visible in one place.

## Prerequisites

- A running API (the examples default to `http://localhost:4001`, the port used
  by `docker compose`; the OpenAPI UI is at `/docs`).
- An API key: `kanzhe_…`, created in the admin panel and shown only once. Create
  it with the **`personal:write`** scope — playlist creation is a mutation and
  checks `hasPersonalWrite(user)`; `personal:read` is read-only. A key (unlike
  an interactive session) must explicitly name the scope. Search and track
  detail need no scope.

Set the environment variables, then run any example:

```bash
export KANZHE_API_URL=http://localhost:4001   # optional; this is the default
export KANZHE_API_KEY='kanzhe_…'                # required for playlist creation
```

| Example | Run |
|---|---|
| curl | `bash examples/curl/example.sh` |
| Node 22+ (`fetch`) | `node examples/node/fetch.mjs` |
| Python 3 (`urllib`, stdlib only) | `python3 examples/python/urllib_example.py` |

Optional override: `KANZHE_QUERY` changes the search term (default `dariush`).
`KANZHE_TRACK_ID` sets the id used for the detail call — Node and Python fall
back to the first search hit; curl needs it set explicitly (and prints a
reminder otherwise).

Every call uses the same header:

```
x-api-key: <your kanzhe_… key>
```

A `401` means the key is unknown/revoked/expired; a `403` on playlist creation
means it is missing `personal:write`. Do not commit real keys — these examples
read them from the environment only.
