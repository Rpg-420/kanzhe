#!/usr/bin/env python3
"""Weekly stream-link health check for hotlink-dependent (unarchived) tracks.

Samples N random public tracks that still stream from their upstream URL,
probes each with HEAD (falling back to a 1-byte range GET), and posts a compact
report to the API so /admin/infra and the daily digest can show it.

Runs on the Altare sandbox (outside Iran, so upstream redirects/blocking differ
less) — see docs/ALTARE-WORKERS-FA.md. Stdlib only.

  python3 link-health.py --limit 150 --env /opt/kanzhe-archive/.env
"""
from __future__ import annotations

import argparse
import concurrent.futures
import json
import os
import sys
import time
import urllib.request

UA = "KanzheLinkHealth/1.0"
TIMEOUT = 15


def load_env(path: str) -> dict[str, str]:
    out: dict[str, str] = {}
    if path and os.path.exists(path):
        for line in open(path, encoding="utf-8"):
            line = line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            k, v = line.split("=", 1)
            out[k.strip()] = v.strip().strip('"').strip("'")
    out.update(os.environ)
    return out


def api(env: dict[str, str], method: str, path: str, payload: dict | None = None):
    base = (env.get("KANZHE_API_BASE") or "https://kanzhe.ir").rstrip("/")
    key = env.get("ARCHIVE_WORKER_KEY", "").strip()
    if not key:
        raise RuntimeError("ARCHIVE_WORKER_KEY is missing")
    data = json.dumps(payload).encode() if payload is not None else None
    req = urllib.request.Request(
        base + path, data=data, method=method,
        headers={"x-archive-worker-key": key, "Content-Type": "application/json", "Accept": "application/json"},
    )
    with urllib.request.urlopen(req, timeout=30) as res:
        return json.load(res)


def healthy(url: str) -> bool:
    try:
        req = urllib.request.Request(url, method="HEAD", headers={"User-Agent": UA})
        with urllib.request.urlopen(req, timeout=TIMEOUT) as res:
            return 200 <= res.status < 400
    except Exception:
        pass
    try:
        req = urllib.request.Request(url, headers={"User-Agent": UA, "Range": "bytes=0-0"})
        with urllib.request.urlopen(req, timeout=TIMEOUT) as res:
            return 200 <= res.status < 400
    except Exception:
        return False


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--env", default="/opt/kanzhe-archive/.env")
    ap.add_argument("--limit", type=int, default=150)
    ap.add_argument("--concurrency", type=int, default=8)
    ap.add_argument("--source", default="")
    args = ap.parse_args()
    env = load_env(args.env)
    started = time.time()
    q = f"/api/v1/internal/archive/link-sample?limit={args.limit}" + (f"&source={args.source}" if args.source else "")
    tracks = api(env, "GET", q).get("tracks") or []
    if not tracks:
        print(json.dumps({"event": "done", "checked": 0, "broken": 0, "note": "no tracks"}), flush=True)
        return 0
    with concurrent.futures.ThreadPoolExecutor(max_workers=max(1, args.concurrency)) as ex:
        results = list(ex.map(lambda t: (t, healthy(t.get("streamUrl") or "")), tracks))
    broken = [{"id": t["id"], "title": t.get("title"), "source": t.get("source"), "url": (t.get("streamUrl") or "")[:160]}
              for t, ok in results if not ok]
    report = {"checked": len(results), "broken": len(broken), "samples": broken[:15]}
    api(env, "POST", "/api/v1/internal/archive/link-report", report)
    out = {"event": "done", **report, "elapsed_s": round(time.time() - started, 1)}
    print(json.dumps(out, ensure_ascii=False), flush=True)
    return 0 if len(broken) < len(results) else 1


if __name__ == "__main__":
    sys.exit(main())
