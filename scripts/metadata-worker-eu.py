#!/usr/bin/env python3
"""Off-Iran metadata sweep: MusicBrainz (+ optional Discogs) + Cover Art Archive.

Runs on the EU relay; talks only tiny JSON to the Iran API and uploads cover
images straight to Hot FTP. MusicBrainz is rate-limited to 1 request/second.
"""
import argparse, hashlib, json, os, re, subprocess, tempfile, time, urllib.request, urllib.parse

def load_env(path):
    out = {}
    if path and os.path.exists(path):
        for line in open(path, encoding="utf-8"):
            s = line.strip()
            if s and not s.startswith("#") and "=" in s:
                k, v = s.split("=", 1); out[k.strip()] = v.strip().strip('"').strip("'")
    out.update(os.environ)
    return out

def api(env, method, path, payload=None):
    base = (env.get("KANZHE_API_BASE") or "https://kanzhe.ir").rstrip("/")
    key = env.get("ARCHIVE_WORKER_KEY", "").strip()
    data = json.dumps(payload).encode() if payload is not None else None
    req = urllib.request.Request(base + path, data=data, method=method, headers={"x-archive-worker-key": key, "Content-Type": "application/json", "Accept": "application/json"})
    with urllib.request.urlopen(req, timeout=30) as r:
        return json.load(r)

def http_get(url, ua="KanzheRadio/1.0 ( https://kanzhe.ir )", timeout=15, retries=3):
    last = None
    for attempt in range(retries):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": ua, "Accept": "application/json"})
            with urllib.request.urlopen(req, timeout=timeout) as r:
                return r.read(), r.headers.get("Content-Type", "")
        except Exception as e:
            last = e; time.sleep(1.5 * (attempt + 1))
    raise last

def mb_search(env, title, artist):
    q = f'artist:"{artist.replace(chr(34), "")}" AND recording:"{title.replace(chr(34), "")}"' if artist else f'recording:"{title.replace(chr(34), "")}"'
    data, _ = http_get("https://musicbrainz.org/ws/2/recording?query=" + urllib.parse.quote(q) + "&fmt=json&limit=3")
    return json.loads(data).get("recordings") or []

def sniff_image(head):
    if head[:3] == b"\xff\xd8\xff": return "jpg"
    if head[:8] == b"\x89PNG\r\n\x1a\n": return "png"
    if head[:4] == b"RIFF" and head[8:12] == b"WEBP": return "webp"
    if head[:6] in (b"GIF87a", b"GIF89a"): return "gif"
    return None

def upload_cover(env, env_path, tmp, ext, size):
    h = hashlib.sha256()
    with open(tmp, "rb") as f:
        for chunk in iter(lambda: f.read(256 * 1024), b""): h.update(chunk)
    sha = h.hexdigest(); key = f"covers/v1/{sha}.{ext}"
    here = os.path.dirname(os.path.abspath(__file__))
    helper = env.get("ARCHIVE_FTP_HELPER") or os.path.join(here, "ftp-upload.js")
    p = subprocess.run(["node", helper, key, tmp, env_path or ""], capture_output=True, text=True, timeout=240)
    if p.returncode != 0:
        raise RuntimeError("cover FTP upload failed: " + (p.stderr or p.stdout or "").strip().splitlines()[-1])
    return sha, key


CREDIT_ROLE_MAP = {"lyricist": "lyricist", "composer": "composer", "writer": "writer", "arranger": "arranger", "producer": "producer", "publisher": "publisher"}

def _mb_wait(state):
    w = max(0, 1.15 - (time.time() - state["last_mb"]))
    if w > 0: time.sleep(w)
    state["last_mb"] = time.time()

def mb_credits(env, rec_id, state):
    _mb_wait(state)
    data, _ = http_get(f"https://musicbrainz.org/ws/2/recording/{rec_id}?inc=artist-rels+work-rels&fmt=json")
    rec = json.loads(data)
    out = []; seen = set()
    def add(name, typ):
        role = CREDIT_ROLE_MAP.get(str(typ or "").lower())
        if not role or not name: return
        name = str(name).strip()
        key = (role, name.lower())
        if name and key not in seen:
            seen.add(key); out.append({"name": name, "role": role})
    for rel in rec.get("relations") or []:
        add((rel.get("artist") or {}).get("name"), rel.get("type"))
    works = [rel.get("work") for rel in (rec.get("relations") or []) if isinstance(rel.get("work"), dict) and rel["work"].get("id")]
    for w in works[:3]:
        try:
            _mb_wait(state)
            wd, _ = http_get(f"https://musicbrainz.org/ws/2/work/{w['id']}?inc=artist-rels&fmt=json")
            for wr in json.loads(wd).get("relations") or []:
                add((wr.get("artist") or {}).get("name"), wr.get("type"))
        except Exception:
            continue
    return out

def process_track(env, env_path, t, state):
    title = (t.get("title") or "").strip(); artist = (t.get("artistName") or "").strip()
    result = {"id": t["id"], "fields": []}
    wait = max(0, 1.15 - (time.time() - state["last_mb"]))
    if wait > 0: time.sleep(wait)
    state["last_mb"] = time.time()
    recordings = mb_search(env, title, artist)
    cand = next((r for r in recordings if float(r.get("score", 0)) >= 70), None)
    if cand:
        rel = (cand.get("releases") or [{}])[0]
        date = str(rel.get("date") or "")
        payload = {"trackId": t["id"]}
        if not t.get("releaseYear") and len(date) >= 4 and date[:4].isdigit():
            payload["releaseYear"] = int(date[:4]); result["fields"].append("releaseYear")
        isrcs = cand.get("isrcs") or []
        if not t.get("isrc") and isrcs:
            payload["isrc"] = isrcs[0]; result["fields"].append("isrc")
        if len(payload) > 1:
            api(env, "POST", "/api/v1/internal/metadata/apply", payload)
        try:
            credits = mb_credits(env, cand["id"], state)
            if credits:
                r = api(env, "POST", "/api/v1/internal/metadata/credits", {"trackId": t["id"], "credits": credits})
                if r.get("created"):
                    result["fields"].append("credits"); result["creditsCreated"] = r.get("created")
        except Exception as e:
            result["creditsError"] = str(e)[:120]
        # Cover Art Archive when the track has no cover yet
        if not t.get("coverMediaObjectId") and not t.get("coverUrl") and rel.get("id"):
            try:
                img, _ = http_get(f"https://coverartarchive.org/release/{rel['id']}/front-500", timeout=20, retries=1)
                if len(img) >= 2000:
                    ext = sniff_image(img[:16])
                    if ext:
                        fd, tmp = tempfile.mkstemp(prefix="kanzhe-cover-", suffix="." + ext); os.close(fd)
                        try:
                            open(tmp, "wb").write(img)
                            sha, key = upload_cover(env, env_path, tmp, ext, len(img))
                            api(env, "POST", "/api/v1/internal/metadata/register-cover", {"trackId": t["id"], "sha256": sha, "ext": ext, "sizeBytes": len(img)})
                            result["fields"].append("cover"); result["coverKey"] = key
                        finally:
                            try: os.unlink(tmp)
                            except OSError: pass
            except Exception as e:
                result["coverError"] = str(e)[:120]
    # Optional Discogs enrichment (needs DISCOGS_TOKEN; skipped when absent)
    token = env.get("DISCOGS_TOKEN", "").strip()
    if token and "genre" not in result["fields"] and not t.get("genre"):
        try:
            w = max(0, 1.0 - (time.time() - state["last_discogs"])); time.sleep(w); state["last_discogs"] = time.time()
            url = "https://api.discogs.com/database/search?" + urllib.parse.urlencode({"q": f"{artist} {title}", "type": "release", "token": token, "per_page": 1})
            data, _ = http_get(url); j = json.loads(data); res = (j.get("results") or [{}])[0]
            genres = res.get("genre") or []; styles = res.get("style") or []
            genre = (genres[0] if genres else (styles[0] if styles else ""))
            rtitle = str(res.get("title") or "").lower()
            tokens = [w for w in re.split(r"\W+", (artist + " " + title).lower()) if len(w) >= 3][:6]
            relevant = bool(tokens) and any(tok in rtitle for tok in tokens)
            if genre and relevant:
                api(env, "POST", "/api/v1/internal/metadata/apply", {"trackId": t["id"], "genre": genre})
                result["fields"].append("genre")
        except Exception as e:
            result["discogsError"] = str(e)[:120]
    return result

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--env", default="/opt/kanzhe-archive/.env")
    ap.add_argument("--limit", type=int, default=50)
    ap.add_argument("--after", default="")
    args = ap.parse_args()
    env = load_env(args.env)
    state = {"last_mb": 0.0, "last_discogs": 0.0, "last_discogs": 0.0}
    done = 0; updated = 0; failed = 0; after = args.after; remaining = args.limit
    print(json.dumps({"event": "start", "limit": args.limit}), flush=True)
    while remaining > 0:
        payload = api(env, "GET", f"/api/v1/internal/metadata/pending?limit={min(50, remaining)}" + (f"&after={after}" if after else ""))
        tracks = payload.get("tracks") or []
        if not tracks: break
        for t in tracks:
            if remaining <= 0: break
            try:
                r = process_track(env, args.env, t, state)
                done += 1
                if r.get("fields"): updated += 1
                print(json.dumps({"event": "processed", **r}), flush=True)
            except Exception as e:
                failed += 1
                print(json.dumps({"event": "failed", "id": t.get("id"), "error": str(e)[:200]}), flush=True)
            remaining -= 1
        nxt = payload.get("next")
        if not nxt or nxt == after: break
        after = nxt
    print(json.dumps({"event": "done", "processed": done, "updated": updated, "failed": failed}), flush=True)

if __name__ == "__main__":
    main()
