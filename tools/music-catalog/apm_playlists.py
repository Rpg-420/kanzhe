#!/usr/bin/env python3
"""Aparat Music playlists: fetch memberships into catalog.sqlite, then emit SQL for the main DB.

  python3 apm_playlists.py fetch          # playlist detail + tracks -> apm_playlist_meta / apm_playlist_tracks
  python3 apm_playlists.py sql [--out ...] # SQL: Playlist (isAuto, autoKind='aparat_<id>') + PlaylistItem
"""
import argparse, json, os, re, sqlite3, sys, time, uuid

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from sources.aparatmusic import Aparat, AparatError

DB = os.path.join(HERE, "catalog.sqlite")
SCRATCH = r"C:\Users\Ahmad\AppData\Local\hermes\cache\scratch"


def sql_lit(v):
    if v is None:
        return "NULL"
    s = str(v).replace("\x00", "").replace("\r", " ").replace("\n", " ").replace("\\", "/")
    return "'" + s.replace("'", "''") + "'"


def db():
    c = sqlite3.connect(DB, timeout=60, isolation_level=None)
    c.row_factory = sqlite3.Row
    c.execute("PRAGMA busy_timeout=60000")
    c.executescript("""
    CREATE TABLE IF NOT EXISTS apm_playlist_meta (
      id TEXT PRIMARY KEY, title TEXT, description TEXT, image TEXT, tracks_count INTEGER, updated_at INTEGER
    );
    CREATE TABLE IF NOT EXISTS apm_playlist_tracks (
      playlist_id TEXT, source_id TEXT, position INTEGER, PRIMARY KEY (playlist_id, source_id)
    );
    """)
    return c


def cmd_fetch(args):
    import concurrent.futures, threading, urllib.request, json as _json
    c = db()
    ids = [r["id"] for r in c.execute("select id from apm_playlists order by tracks_count desc, id")]
    lock = threading.Lock()
    done = {"n": 0}
    UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120.0 Safari/537.36"

    def get(path, **params):
        from urllib.parse import urlencode
        url = "https://aparatmusic.com/api/v1" + path + ("?" + urlencode(params) if params else "")
        req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": "application/json",
                                                   "X-WEB-VERSION": "1.0.10", "Referer": "https://aparatmusic.com/"})
        for attempt in range(4):
            try:
                with urllib.request.urlopen(req, timeout=40) as r:
                    return _json.loads(r.read().decode("utf-8"))
            except Exception as e:
                if attempt == 3:
                    raise
                time.sleep(1.5 * (attempt + 1))

    def one(pid):
        try:
            d = get(f"/playlists/{pid}")
            pos = 0; page = 1
            rows = []
            while True:
                r = get(f"/playlists/{pid}/tracks", page=page)
                data = r.get("data") if isinstance(r, dict) else r
                data = data or []
                for t in data:
                    if t.get("id"):
                        rows.append((pid, t["id"], pos)); pos += 1
                if not (isinstance(r, dict) and r.get("has_next_page")) or not data or page > 30:
                    break
                page += 1
            with lock:
                cc = db()
                if isinstance(d, dict) and d.get("id"):
                    cc.execute("""INSERT INTO apm_playlist_meta(id,title,description,image,tracks_count,updated_at) VALUES(?,?,?,?,?,?)
                                  ON CONFLICT(id) DO UPDATE SET title=excluded.title, description=excluded.description,
                                    image=excluded.image, tracks_count=excluded.tracks_count, updated_at=excluded.updated_at""",
                               (pid, d.get("title"), d.get("description"), d.get("image"), int(d.get("tracks_count") or 0), int(time.time())))
                cc.executemany("INSERT OR IGNORE INTO apm_playlist_tracks(playlist_id,source_id,position) VALUES(?,?,?)", rows)
                done["n"] += 1
                if done["n"] % 20 == 0:
                    print(f"[{time.strftime('%H:%M:%S')}] {done['n']}/{len(ids)} playlists, members={cc.execute('select count(*) from apm_playlist_tracks').fetchone()[0]}", flush=True)
        except Exception as e:
            print("err", pid, str(e)[:100], flush=True)

    with concurrent.futures.ThreadPoolExecutor(args.workers) as ex:
        list(ex.map(one, ids))
    print("fetched", c.execute("select count(*) from apm_playlist_meta").fetchone()[0], "playlists;",
          c.execute("select count(*) from apm_playlist_tracks").fetchone()[0], "memberships")


def cmd_sql(args):
    c = db()
    out = args.out or os.path.join(SCRATCH, "aparat_playlists.sql")
    lines = ["BEGIN;"]
    n_pl = 0; n_items = 0
    rows = c.execute("""select p.id, coalesce(m.title, p.title) title, m.description, m.image, p.category,
                               (select count(*) from apm_playlist_tracks t where t.playlist_id=p.id) cnt
                        from apm_playlists p left join apm_playlist_meta m on m.id=p.id order by cnt desc""").fetchall()
    for r in rows:
        items = c.execute("select source_id from apm_playlist_tracks where playlist_id=? order by position", (r["id"],)).fetchall()
        if not items:
            continue
        pid = str(uuid.uuid4())
        title = (r["title"] or "").strip() or f"پلی‌لیست آپارات {r['id']}"
        desc = (r["description"] or "").strip() or f"پلی‌لیست برگزیده اپارات موزیک — دسته {r['category'] or ''}".strip()
        kind = "aparat_" + r["id"]
        lines.append(
            "INSERT INTO \"Playlist\" (id,\"ownerId\",title,description,\"isPublic\",\"coverUrl\",\"isAuto\",\"autoKind\",\"createdAt\",\"updatedAt\") "
            "SELECT " + sql_lit(pid) + ", u.id, " + sql_lit(title) + ", " + sql_lit(desc) + ", true, " + sql_lit(r["image"]) +
            ", true, " + sql_lit(kind) + ", now(), now() FROM (SELECT id FROM \"User\" WHERE role='superadmin' ORDER BY \"createdAt\" ASC LIMIT 1) u "
            "WHERE NOT EXISTS (SELECT 1 FROM \"Playlist\" p2 WHERE p2.\"autoKind\"=" + sql_lit(kind) + ");"
        )
        n_pl += 1
        for pos, it in enumerate(items):
            lines.append(
                "INSERT INTO \"PlaylistItem\" (id,\"playlistId\",\"trackId\",position) "
                "SELECT gen_random_uuid(), p.id, t.id, " + str(pos) + " FROM \"Track\" t JOIN \"Playlist\" p ON p.\"autoKind\"=" + sql_lit(kind) +
                " WHERE t.\"sourceId\"=" + sql_lit("apm-" + it["source_id"]) + " ON CONFLICT (\"playlistId\",\"trackId\") DO NOTHING;"
            )
            n_items += 1
    lines.append("COMMIT;")
    open(out, "w", encoding="utf-8").write("\n".join(lines) + "\n")
    print(json.dumps({"playlists": n_pl, "items": n_items, "sql": out, "bytes": os.path.getsize(out)}))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("cmd", choices=["fetch", "sql"])
    ap.add_argument("--out", default="")
    ap.add_argument("--workers", type=int, default=6)
    a = ap.parse_args()
    if a.cmd == "fetch":
        cmd_fetch(a)
    else:
        cmd_sql(a)


if __name__ == "__main__":
    main()
