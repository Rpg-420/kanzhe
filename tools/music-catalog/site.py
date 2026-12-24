#!/usr/bin/env python3
"""Build the static archive site (site/index.html + site/data.js) from catalog.sqlite."""
import json, os, time
from store import Store, norm

HERE = os.path.dirname(os.path.abspath(__file__))
SITE = os.path.join(HERE, "site")


def local_or_small(local, url):
    """Prefer the locally mirrored cover (site/covers/<file>), fall back to the small remote URL."""
    if local:
        return "covers/" + local
    return small_cover(url)


def small_cover(u):
    """img.melodify.pw throttles the big variants into timeouts from Iran; use the small ones."""
    if not u:
        return ""
    return (u.replace("-thumb-640.", "-thumb-200.")
             .replace("-thumb-500.", "-thumb-300.")
             .replace("-optimized.", "-thumb-300."))


def build():
    os.makedirs(SITE, exist_ok=True)
    s = Store()
    db = s.db
    tracks = db.execute("SELECT * FROM tracks ORDER BY created_at DESC, uid").fetchall()
    idx = {}
    out_tracks = []
    for t in tracks:
        idx[t["uid"]] = len(out_tracks)
        out_tracks.append({
            "i": t["uid"], "t": t["title"], "a": "، ".join(json.loads(t["artist_names"] or "[]")),
            "al": t["album"] or "", "d": t["duration"] or 0, "c": local_or_small(t["cover_local"], t["cover"] or ""),
            "h": t["audio_hash"] or "", "s": t["audio_sig"] or "", "u": (t["stream_url"] or "") if "stream_url" in t.keys() else "",
            "l": 1 if t["has_lyrics"] else 0, "x": 1 if t["is_demo"] else 0,
            "ir": t["isrc"] or "", "src": t["source"],
        })
    # playlists
    pls = []
    rows = db.execute("""
        SELECT p.pid, p.title, p.cover, p.cover_local, p.kind, p.subtitle, p.tracks_count,
               (SELECT COUNT(*) FROM playlist_tracks pt WHERE pt.pid = p.pid) AS n
        FROM playlists p ORDER BY p.kind='chart' DESC, n DESC
    """).fetchall()
    for p in rows:
        members = db.execute("SELECT uid FROM playlist_tracks WHERE pid=? ORDER BY position", (p["pid"],)).fetchall()
        tids = [idx[r["uid"]] for r in members if r["uid"] in idx]
        if not tids:
            continue
        pls.append({"id": p["pid"], "t": p["title"], "c": local_or_small(p["cover_local"], p["cover"] or ""), "k": p["kind"],
                    "sub": p["subtitle"] or "", "cnt": p["tracks_count"] or len(tids), "tr": tids})
    # artists
    artist_index = {}
    rows = db.execute("SELECT name, name_norm, image, image_local, tracks_count, tracks_crawled FROM artists").fetchall()
    name_to_tracks = {}
    for i, t in enumerate(out_tracks):
        for part in json.loads(tracks[i]["artist_names"] or "[]"):
            name_to_tracks.setdefault(norm(part), []).append(i)

    artists = []
    seen = set()
    for a in rows:
        key = a["name_norm"]
        tids = name_to_tracks.get(key) or []
        if not tids:
            continue
        if key in seen:
            continue
        seen.add(key)
        cover = local_or_small(a["image_local"], a["image"] or "") or out_tracks[tids[0]]["c"]
        artists.append({"n": a["name"], "img": cover, "cnt": a["tracks_count"] or len(tids),
                        "t": tids[:60]})
    artists.sort(key=lambda x: -x["cnt"])

    # lyrics (plain for all, synced lines for the first 1500)
    lyrics = {}
    for row in db.execute("SELECT uid, synced, plain FROM lyrics").fetchall():
        if row["uid"] not in idx:
            continue
        item = {}
        if row["plain"]:
            item["p"] = row["plain"][:4000]
        if row["synced"] and len(lyrics) < 1500:
            lines = []
            for ln in row["synced"].splitlines():
                if not ln.strip().startswith("["):
                    continue
                try:
                    stamp, text = ln.split("]", 1)
                    mm, rest = stamp[1:].split(":")
                    sec = int(mm) * 60 + float(rest.replace(":", "."))
                    lines.append([round(sec, 2), text.strip()])
                except Exception:
                    continue
            if lines:
                item["s"] = lines
        if item:
            lyrics[idx[row["uid"]]] = item

    # smart playlists (need the lyrics map, so built after it)
    smart = []

    def add_smart(pid, title, tids, sub):
        if tids:
            smart.append({"id": pid, "t": title, "c": (out_tracks[tids[0]]["c"] if tids else ""),
                          "k": "smart", "sub": sub, "cnt": len(tids), "tr": tids})

    add_smart("smart:new", "تازه‌ها", list(range(min(120, len(out_tracks)))), "آخرین ترک‌های خزیده‌شده")
    lyr_idx = [i for i in lyrics.keys()]
    add_smart("smart:lyrics", "با لیریکس", lyr_idx[:150], "ترک‌های دارای متن ذخیره‌شده")
    playable = [i for i, t in enumerate(out_tracks) if t["s"] or t["u"]]
    add_smart("smart:playable", "قابل پخش", playable[:200], "لینک CDN فعال دارند")

    cat = {
        "generatedAt": int(time.time()),
        "stats": s.stats(),
        "tracks": out_tracks,
        "playlists": pls + smart,
        "artists": artists,
        "lyrics": lyrics,
    }
    with open(os.path.join(SITE, "data.js"), "w", encoding="utf-8") as f:
        f.write("window.CATALOG=")
        json.dump(cat, f, ensure_ascii=False, separators=(",", ":"))
        f.write(";")
    html = open(os.path.join(HERE, "site_template.html"), encoding="utf-8").read()
    open(os.path.join(SITE, "index.html"), "w", encoding="utf-8").write(html)
    print("site built:", json.dumps({k: len(v) for k, v in cat.items() if isinstance(v, (list, dict))}, ensure_ascii=False))
    print("stats:", json.dumps(cat["stats"], ensure_ascii=False))


if __name__ == "__main__":
    build()
