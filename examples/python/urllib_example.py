#!/usr/bin/env python3
"""Radio Kanzhe public API — stdlib urllib + x-api-key. See examples/README.md."""

import json
import os
import sys
import urllib.error
import urllib.parse
import urllib.request

BASE = os.environ.get("KANZHE_API_URL", "http://localhost:4001").rstrip("/")
KEY = os.environ.get("KANZHE_API_KEY", "")
QUERY = os.environ.get("KANZHE_QUERY", "dariush")


def api(path, payload=None):
    """Send GET (or POST with a JSON body) and return the decoded JSON."""
    data = None if payload is None else json.dumps(payload).encode("utf-8")
    request = urllib.request.Request(
        BASE + path,
        data=data,
        method="POST" if data is not None else "GET",
        headers={"x-api-key": KEY, "content-type": "application/json"},
    )
    try:
        with urllib.request.urlopen(request) as response:
            return json.load(response)
    except urllib.error.HTTPError as error:
        raise SystemExit(f"{error.code}: {error.read().decode('utf-8', 'replace')}") from error


def main():
    if not KEY:
        raise SystemExit("Set KANZHE_API_KEY to a kanzhe_… key (personal:write is needed for playlists).")

    # 1) Search tracks — GET /api/v1/tracks?q=
    query = urllib.parse.urlencode({"q": QUERY, "limit": 5})
    tracks = api(f"/api/v1/tracks?{query}")["tracks"]
    print("search:", "\n  ".join(f"{t['id']} — {t['title']}" for t in tracks))

    # 2) Track detail — GET /api/v1/tracks/:id
    track_id = os.environ.get("KANZHE_TRACK_ID") or (tracks[0]["id"] if tracks else None)
    if track_id:
        track = api(f"/api/v1/tracks/{urllib.parse.quote(track_id, safe='')}")["track"]
        print("track detail:", track["title"], "—", track["artistName"])
    else:
        print("track detail: no results; set KANZHE_TRACK_ID to inspect a known track.")

    # 3) Create a playlist — POST /api/v1/playlists (needs the personal:write scope)
    playlist = api(
        "/api/v1/playlists",
        {"title": "API example playlist", "description": "Created with urllib", "isPublic": False},
    )["playlist"]
    print("created playlist:", playlist["id"], playlist["title"])


if __name__ == "__main__":
    sys.exit(main())
