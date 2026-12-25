#!/usr/bin/env bash
# Radio Kanzhe public API — curl + x-api-key. See examples/README.md.
set -euo pipefail

BASE="${KANZHE_API_URL:-http://localhost:4001}"
KEY="${KANZHE_API_KEY:-}"
if [ -z "$KEY" ]; then
  echo "Set KANZHE_API_KEY to a kanzhe_… key (with personal:write for playlists)." >&2
  exit 1
fi
QUERY="${KANZHE_QUERY:-dariush}"

# 1) Search tracks — GET /api/v1/tracks?q=
echo "== search =="
curl -sS --fail -G "$BASE/api/v1/tracks" \
  -H "x-api-key: $KEY" \
  --data-urlencode "q=$QUERY" \
  --data-urlencode 'limit=5'
echo

# 2) Track detail — GET /api/v1/tracks/:id
ID="${KANZHE_TRACK_ID:-}"
if [ -n "$ID" ]; then
  echo "== track detail =="
  curl -sS --fail "$BASE/api/v1/tracks/$ID" -H "x-api-key: $KEY"
  echo
else
  echo "== track detail: set KANZHE_TRACK_ID to a real id from the search above =="
fi

# 3) Create a playlist — POST /api/v1/playlists (needs the personal:write scope)
echo "== create playlist =="
curl -sS --fail -X POST "$BASE/api/v1/playlists" \
  -H "x-api-key: $KEY" \
  -H 'content-type: application/json' \
  --data '{"title":"API example playlist","description":"Created with curl","isPublic":false}'
echo
