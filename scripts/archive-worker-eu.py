#!/usr/bin/env python3
"""
Kanzhe off-Iran archive worker (stdlib only). Canonical copy: tools/music-catalog/relay/archive-worker-eu.py

Downloads direct HTTP audio outside Iran, uploads the bytes straight to the
Hot FTP host (content-addressed `audio/v1/<sha[:2]>/<sha>.<ext>`), then sends
only a tiny JSON registration to the Iran API. No audio byte passes through the
Iran server.

Run on the Altare sandbox (nl-ams01.altare.global, /opt/kanzhe-archive) or any foreign VPS:
  python3 archive-worker.py --source AUDIUS --limit 100 --api https://kanzhe.ir --env /opt/kanzhe-archive/.env
"""
from __future__ import annotations

import argparse
import concurrent.futures
import ftplib
import hashlib
import json
import os
import posixpath
import ssl
import sys
import tempfile
import subprocess
import time
import urllib.request

AUDIO_EXTENSIONS = {"mp3", "m4a", "flac", "ogg", "oga", "opus", "wav", "aac", "weba"}
MAX_FILE_BYTES = 80 * 1024 * 1024
MIN_FILE_BYTES = 32 * 1024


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


def sniff_audio_ext(head: bytes) -> str | None:
    if len(head) < 4:
        return None
    if head[:3] == b"ID3":
        return "mp3"
    if head[0] == 0xFF and (head[1] & 0xF0) == 0xF0:
        return "aac" if (head[1] & 0x06) == 0 else "mp3"
    if len(head) >= 8 and head[4:8] == b"ftyp":
        return "m4a"
    if head[:4] == b"OggS":
        return "ogg"
    if head[:4] == b"fLaC":
        return "flac"
    if len(head) >= 12 and head[:4] == b"RIFF" and head[8:12] == b"WAVE":
        return "wav"
    if head[:4] == b"\x1a\x45\xdf\xa3":
        return "weba"
    return None


def download(url: str) -> tuple[str, str, str, int]:
    req = urllib.request.Request(url, headers={"User-Agent": "KanzheArchive/1.0"})
    fd, tmp = tempfile.mkstemp(prefix="kanzhe-arch-", suffix=".bin")
    os.close(fd)
    h = hashlib.sha256()
    size = 0
    head = b""
    try:
        with urllib.request.urlopen(req, timeout=90) as res:
            ct = (res.headers.get("Content-Type") or "").lower()
            if res.status not in (200, 206):
                raise RuntimeError(f"http status {res.status}")
            if ct and not (ct.startswith("audio/") or "octet-stream" in ct):
                raise RuntimeError(f"unexpected content-type {ct[:60]}")
            with open(tmp, "wb") as f:
                while True:
                    chunk = res.read(256 * 1024)
                    if not chunk:
                        break
                    size += len(chunk)
                    if size > MAX_FILE_BYTES:
                        raise RuntimeError("file exceeds max size")
                    if len(head) < 16:
                        head += chunk[:16 - len(head)]
                    h.update(chunk)
                    f.write(chunk)
        if size < MIN_FILE_BYTES:
            raise RuntimeError(f"file too small ({size} bytes)")
        ext = sniff_audio_ext(head)
        if ext not in AUDIO_EXTENSIONS:
            # fall back to content-type-derived extension only when bytes are unknown
            ext = "m4a" if b"mp4" in ct.encode() else "mp3" if "mpeg" in ct else ""
        if ext not in AUDIO_EXTENSIONS:
            raise RuntimeError(f"unsupported audio container (ct={ct[:40]})")
        return tmp, h.hexdigest(), ext, size
    except Exception:
        try:
            os.unlink(tmp)
        except OSError:
            pass
        raise


def upload_hot(env: dict[str, str], key: str, tmp: str, size: int, env_path: str) -> bool:
    """Upload through the Node basic-ftp helper (the same driver semantics as the API).

    Python's ftplib data-channel TLS handshake is rejected by this host; Node's
    basic-ftp (already used by apps/api ftp-hot driver) works reliably.
    """
    here = os.path.dirname(os.path.abspath(__file__))
    helper = env.get("ARCHIVE_FTP_HELPER") or os.path.join(here, "ftp-upload.js")
    last_detail = ""
    for attempt in range(3):
        proc = subprocess.run(
            ["node", helper, key, tmp, env_path or ""],
            capture_output=True, text=True, timeout=300,
        )
        if proc.returncode == 0:
            return True
        detail = (proc.stderr or proc.stdout or "").strip().splitlines()
        last_detail = detail[-1] if detail else f"exit {proc.returncode}"
        time.sleep(2 * (attempt + 1))
    raise RuntimeError("ftp upload failed: " + last_detail[:220])


def api_request(env: dict[str, str], method: str, path: str, payload: dict | None = None):
    base = (env.get("KANZHE_API_BASE") or env.get("ARCHIVE_API_BASE") or "https://kanzhe.ir").rstrip("/")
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


def probe_size(url: str) -> int:
    """Cheap HEAD/range probe so oversized files are skipped without downloading 80MB first."""
    headers = {"User-Agent": "KanzheArchive/1.0"}
    try:
        req = urllib.request.Request(url, method="HEAD", headers=headers)
        with urllib.request.urlopen(req, timeout=20) as res:
            n = res.headers.get("Content-Length")
            if n and n.strip().isdigit():
                return int(n)
    except Exception:
        pass
    try:
        req = urllib.request.Request(url, headers={**headers, "Range": "bytes=0-0"})
        with urllib.request.urlopen(req, timeout=20) as res:
            cr = res.headers.get("Content-Range") or ""
            if "/" in cr and cr.rsplit("/", 1)[1].strip().isdigit():
                return int(cr.rsplit("/", 1)[1].strip())
    except Exception:
        pass
    return 0


def process_track(env: dict[str, str], track: dict, env_path: str) -> dict:
    url = track.get("streamUrl") or ""
    if not (url.startswith("http://") or url.startswith("https://")):
        raise RuntimeError("non-http streamUrl")
    tmp = None
    try:
        announced = probe_size(url)
        if announced > MAX_FILE_BYTES:
            raise RuntimeError("file exceeds max size")
        tmp, sha256, ext, size = download(url)
        key = f"audio/v1/{sha256[:2]}/{sha256}.{ext}"
        upload_hot(env, key, tmp, size, env_path)
        api_request(env, "POST", "/api/v1/internal/archive/register", {
            "trackId": track["id"], "sha256": sha256, "sizeBytes": size, "ext": ext,
            "bitrate": track.get("qualityBitrate") or None,
            "durationMs": (track.get("duration") or 0) * 1000 if track.get("duration") else None,
        })
        return {"ok": True, "id": track["id"], "key": key, "bytes": size, "sha256": sha256}
    finally:
        if tmp:
            try:
                os.unlink(tmp)
            except OSError:
                pass


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--env", default="/opt/kanzhe-archive/.env")
    ap.add_argument("--api", default="")
    ap.add_argument("--source", default="AUDIUS")
    ap.add_argument("--limit", type=int, default=20)
    ap.add_argument("--after", default="")
    ap.add_argument("--concurrency", type=int, default=1)
    ap.add_argument("--min-plays", type=int, default=0)
    ap.add_argument("--played-only", action="store_true")
    ap.add_argument("--max-bytes", type=int, default=0)
    ap.add_argument("--fetch", type=int, default=50)
    args = ap.parse_args()
    env = load_env(args.env)
    if args.api:
        env["KANZHE_API_BASE"] = args.api

    remaining = args.limit
    after = args.after
    done = 0
    failed = 0
    bytes_total = 0
    skipped_done = 0
    started = time.time()
    print(json.dumps({"event": "start", "source": args.source, "limit": args.limit, "api": env.get("KANZHE_API_BASE") or "https://kanzhe.ir"}), flush=True)

    while remaining > 0:
        take = min(args.fetch, remaining)
        path = f"/api/v1/internal/archive/pending?source={args.source}&limit={take}" + (f"&after={after}" if after else "")
        if args.played_only:
            path += "&played=1"
        if args.min_plays > 0:
            path += f"&minPlays={args.min_plays}"
        payload = api_request(env, "GET", path)
        tracks = payload.get("tracks") or []
        if not tracks:
            break
        batch = tracks[:remaining]
        if args.max_bytes:
            affordable = []
            for t in batch:
                if bytes_total >= args.max_bytes:
                    break
                affordable.append(t)
            if not affordable:
                print(json.dumps({"event": "budget-hit", "bytes": bytes_total}), flush=True)
                remaining = 0
                break
            batch = affordable
        def report(res: tuple) -> None:
            nonlocal done, failed, bytes_total
            if res[0] == "ok":
                r = res[1]
                done += 1
                bytes_total += r["bytes"]
                print(json.dumps({"event": "archived", **r}), flush=True)
            else:
                _, t, emsg = res
                failed += 1
                print(json.dumps({"event": "failed", "id": t.get("id"), "error": emsg}), flush=True)
                # Permanent, per-track reasons: retrying can never succeed, and leaving
                # the row unmarked keeps it at the head of the queue forever (wasting
                # every later batch). Mark it skipped so the queue moves on.
                permanent = (
                    "HTTP Error 403", "HTTP Error 404", "HTTP Error 410",
                    "file exceeds max size", "file too small",
                    "unsupported audio container", "unexpected content-type",
                    "non-http streamUrl",
                )
                if any(code in emsg for code in permanent):
                    try:
                        api_request(env, "POST", "/api/v1/internal/archive/mark-failed", {"trackId": t["id"]})
                    except Exception:
                        pass

        workers = max(1, min(args.concurrency, len(batch)))
        if workers > 1:
            with concurrent.futures.ThreadPoolExecutor(max_workers=workers) as ex:
                futs = {ex.submit(process_track, env, t, args.env): t for t in batch}
                for fut in concurrent.futures.as_completed(futs):
                    t = futs[fut]
                    try:
                        report(("ok", fut.result()))
                    except Exception as e:
                        report(("err", t, str(e)[:220]))
        else:
            for t in batch:
                try:
                    report(("ok", process_track(env, t, args.env)))
                except Exception as e:
                    report(("err", t, str(e)[:220]))
        remaining -= len(batch)
        next_cursor = payload.get("next")
        if not next_cursor or next_cursor == after:
            break
        after = next_cursor
    print(json.dumps({"event": "done", "archived": done, "failed": failed, "bytes": bytes_total, "elapsed_s": round(time.time() - started, 1)}), flush=True)
    return 0 if done > 0 or failed == 0 else 1


if __name__ == "__main__":
    sys.exit(main())
