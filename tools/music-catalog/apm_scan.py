#!/usr/bin/env python3
"""Aparat Music scanner — discovery + catalogue scan into catalog.sqlite (source='aparat').

Phases:
  init                    create the apm_* tables and add the extra track columns
  seeds [--bigrams N]     discover artists from Persian letters/bigrams + /artists pages + home
  scan-artists [--limit]  for every discovered artist: detail, tracks (pages), albums, album tracks
  categories              categories -> playlists -> tracks (also seeds artists)
  home                    home shelves (featured / recommended) -> tracks
  stats                   counters
  diff <export.json>      compare APARAT tracks against the main DB export (title+artist normalised)
"""
import argparse, json, os, re, sqlite3, sys, time

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from store import Store, norm
from sources.aparatmusic import Aparat, AparatError, synced_to_lrc

DB = os.path.join(HERE, "catalog.sqlite")
PE = "ابپتجچحخدرزژسشصطظعغفقکگلمنوهیآأإءئؤكديكةۀ"


class Scan:
    def __init__(self, args):
        self.args = args
        self.ap = Aparat()
        self.db = sqlite3.connect(DB, timeout=60, isolation_level=None)
        self.db.row_factory = sqlite3.Row
        self.db.execute("PRAGMA busy_timeout=60000")
        self.t0 = time.time()
        self.init()

    def log(self, *a):
        print(f"[{int(time.time()-self.t0):5d}s]", *a, flush=True)

    def init(self):
        self.db.executescript("""
        CREATE TABLE IF NOT EXISTS apm_artists (
          id TEXT PRIMARY KEY, slug TEXT, name TEXT, name_fa TEXT, name_en TEXT,
          image TEXT, bio TEXT, tracks_count INTEGER DEFAULT 0, albums_count INTEGER DEFAULT 0,
          likes_count INTEGER DEFAULT 0, scanned INTEGER DEFAULT 0, discovered_at INTEGER, scanned_at INTEGER
        );
        CREATE TABLE IF NOT EXISTS apm_albums (
          id TEXT PRIMARY KEY, slug TEXT, title TEXT, title_fa TEXT, title_en TEXT, image TEXT,
          artist_id TEXT, tracks_count INTEGER DEFAULT 0, fetched INTEGER DEFAULT 0, created_at INTEGER
        );
        CREATE TABLE IF NOT EXISTS apm_playlists (
          id TEXT PRIMARY KEY, title TEXT, category TEXT, tracks_count INTEGER DEFAULT 0,
          fetched INTEGER DEFAULT 0, created_at INTEGER
        );
        """)
        cols = [r[1] for r in self.db.execute("PRAGMA table_info(tracks)")]
        for c, t in (("stream_url", "TEXT"), ("quality", "TEXT")):
            if c not in cols:
                self.db.execute(f"ALTER TABLE tracks ADD COLUMN {c} {t}")

    # ---------- helpers ----------
    def save_artist(self, a):
        aid = a.get("id")
        if not aid:
            return
        self.db.execute("""
            INSERT INTO apm_artists(id,slug,name,name_fa,name_en,image,bio,tracks_count,albums_count,likes_count,discovered_at)
            VALUES(?,?,?,?,?,?,?,?,?,?,?)
            ON CONFLICT(id) DO UPDATE SET
              slug=COALESCE(excluded.slug,apm_artists.slug),
              name=COALESCE(excluded.name,apm_artists.name),
              name_fa=COALESCE(excluded.name_fa,apm_artists.name_fa),
              name_en=COALESCE(excluded.name_en,apm_artists.name_en),
              image=COALESCE(excluded.image,apm_artists.image),
              bio=COALESCE(excluded.bio,apm_artists.bio),
              tracks_count=MAX(apm_artists.tracks_count, COALESCE(excluded.tracks_count,0)),
              albums_count=MAX(apm_artists.albums_count, COALESCE(excluded.albums_count,0)),
              likes_count=MAX(apm_artists.likes_count, COALESCE(excluded.likes_count,0))
        """, (aid, a.get("slug"), a.get("name") or a.get("name_fa"), a.get("name_fa"), a.get("name_en"),
              a.get("image"), a.get("bio"), int(a.get("tracks_count") or 0), int(a.get("albums_count") or 0),
              int(a.get("likes_count") or 0), int(time.time())))

    def save_track(self, t):
        tid = t.get("id")
        if not tid:
            return None
        artists = [a.get("name_fa") or a.get("name") or a.get("name_en") for a in (t.get("artists") or []) if a]
        for a in (t.get("artists") or []):
            self.save_artist({"id": a.get("id"), "slug": a.get("slug"), "name": a.get("name"),
                              "name_fa": a.get("name_fa"), "name_en": a.get("name_en"),
                              "image": a.get("image"), "bio": a.get("bio")})
        album = t.get("album") or {}
        title = t.get("title_fa") or t.get("title") or t.get("title_en") or ""
        synced_rows = t.get("synced_lyrics") or []
        has_lyrics = bool(t.get("lyrics")) or bool(synced_rows)
        uid = f"aparat:{tid}"
        mq = re.search(r"-(\d+)-", (t.get("url") or "").split("?")[0].split("/")[-1])
        quality = mq.group(1) if mq else None
        self.db.execute("""
            INSERT INTO tracks(uid,source,source_id,title,title_norm,artist_names,album,duration,cover,isrc,
                               audio_hash,has_lyrics,is_demo,downloadable,alt_title,stream_url,quality,created_at,updated_at)
            VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
            ON CONFLICT(uid) DO UPDATE SET
              title=excluded.title, title_norm=excluded.title_norm, artist_names=excluded.artist_names,
              album=COALESCE(excluded.album,tracks.album), duration=COALESCE(excluded.duration,tracks.duration),
              cover=COALESCE(excluded.cover,tracks.cover), alt_title=COALESCE(excluded.alt_title,tracks.alt_title),
              stream_url=COALESCE(excluded.stream_url,tracks.stream_url), quality=excluded.quality,
              has_lyrics=MAX(tracks.has_lyrics,excluded.has_lyrics), updated_at=excluded.updated_at
        """, (uid, "aparat", tid, title, norm(title),
              json.dumps([x for x in artists if x], ensure_ascii=False),
              (album.get("title_fa") or album.get("title") or album.get("title_en")) if isinstance(album, dict) else None,
              t.get("duration"), t.get("image"), None, None, int(has_lyrics), 0, 1,
              t.get("title_en") or t.get("title"), t.get("url"), quality,
              int(time.time()), int(time.time())))
        # lyrics
        plain = t.get("lyrics") or ""
        lrc = synced_to_lrc(synced_rows)
        if plain or lrc:
            self.db.execute("""INSERT INTO lyrics(uid,source,synced,plain,updated_at) VALUES(?,?,?,?,?)
                ON CONFLICT(uid) DO UPDATE SET synced=COALESCE(NULLIF(excluded.synced,''),lyrics.synced),
                  plain=COALESCE(NULLIF(excluded.plain,''),lyrics.plain), updated_at=excluded.updated_at""",
                            (uid, "aparat", lrc, plain, int(time.time())))
        return uid

    # ---------- phases ----------
    def ph_seeds(self):
        bigrams = self.args.bigrams or 0
        seeds = list(PE) + ["آ", "موزیک", "آهنگ", "خواننده"]
        letters = "ابپتجچحخدرزژسشصطظعغفقکگلمنوهی"
        if bigrams:
            for a in letters:
                for b in letters:
                    seeds.append(a + b)
                    if len(seeds) > bigrams + 40:
                        break
                if len(seeds) > bigrams + 40:
                    break
        self.log("seeds:", len(seeds))
        found = 0
        for i, s in enumerate(seeds):
            try:
                for a in self.ap.search_artists(s):
                    self.save_artist(a); found += 1
            except AparatError as e:
                self.log("seed err", s, e)
            if i % 25 == 0:
                self.log(f"seed {i}/{len(seeds)} artists={self.db.execute('select count(*) from apm_artists').fetchone()[0]}")
        # /artists pages (public list is capped ~ page 50)
        for page in range(1, 55):
            try:
                r = self.ap.artists_page(page)
            except AparatError as e:
                self.log("artists page err", page, e); break
            data = r.get("data") or []
            for a in data:
                self.save_artist(a); found += 1
            if not r.get("has_next_page") or not data:
                self.log("artists list ended at page", page); break
        # home recommended artists
        try:
            r = self.ap.home("recommended-artists")
            for a in (r if isinstance(r, list) else r.get("data") or []):
                self.save_artist(a); found += 1
        except Exception as e:
            self.log("home recommended-artists err", e)
        self.log("discovered artists:", self.db.execute("select count(*) from apm_artists").fetchone()[0], "raw rows", found)

    def ph_home(self):
        for key in ("featured-tracks", "recommended-tracks", "featured", "featured-track"):
            try:
                r = self.ap.home(key)
            except Exception as e:
                self.log("home err", key, e); continue
            items = r if isinstance(r, list) else (r.get("data") or [])
            n = 0
            for t in items:
                if isinstance(t, dict) and t.get("id"):
                    self.save_track(t); n += 1
            self.log(f"home/{key}: {n} tracks")

    def ph_categories(self):
        cats = []
        try:
            cats = self.ap.categories()
        except Exception as e:
            self.log("cats err", e)
        pls = 0
        for c in cats:
            cid = c.get("id")
            for page in range(1, 30):
                try:
                    r = self.ap.category_playlists(cid, page=page)
                except AparatError as e:
                    self.log("cat playlists err", cid, e); break
                data = r.get("data") if isinstance(r, dict) else r
                data = data or []
                for p in data:
                    if not p.get("id"):
                        continue
                    self.db.execute("""INSERT INTO apm_playlists(id,title,category,tracks_count,created_at) VALUES(?,?,?,?,?)
                        ON CONFLICT(id) DO UPDATE SET title=excluded.title, tracks_count=MAX(apm_playlists.tracks_count, COALESCE(excluded.tracks_count,0))""",
                                    (p["id"], p.get("title") or p.get("name") or "", c.get("title") or cid,
                                     int(p.get("tracks_count") or 0), int(time.time())))
                    pls += 1
                if not (isinstance(r, dict) and r.get("has_next_page")) or not data:
                    break
        self.log(f"categories {len(cats)} playlists {pls}")

    def ph_playlists(self):
        rows = self.db.execute("select * from apm_playlists where fetched=0 order by tracks_count desc").fetchall()
        self.log("playlist tracks:", len(rows))
        for i, p in enumerate(rows):
            n = 0
            for page in range(1, 40):
                try:
                    r = self.ap.playlist_tracks(p["id"], page=page)
                except AparatError as e:
                    self.log("pl err", p["id"], e); break
                data = r.get("data") if isinstance(r, dict) else r
                data = data or []
                for t in data:
                    if t.get("id"):
                        self.save_track(t); n += 1
                if not (isinstance(r, dict) and r.get("has_next_page")) or not data:
                    break
            self.db.execute("update apm_playlists set fetched=1 where id=?", (p["id"],))
            if i % 10 == 0:
                self.log(f"playlist {i}/{len(rows)} {p['id']} +{n}")

    def ph_scan_artists(self):
        limit = self.args.limit or 100000
        rows = self.db.execute("select * from apm_artists where scanned=0 order by tracks_count desc limit ?", (limit,)).fetchall()
        self.log("scan artists:", len(rows))
        for i, a in enumerate(rows):
            page = 1
            while True:
                try:
                    r = self.ap.artist_tracks(a["id"], page=page)
                except AparatError as e:
                    self.log("artist tracks err", a["id"], e); break
                data = r.get("data") if isinstance(r, dict) else r
                data = data or []
                for t in data:
                    self.save_track(t)
                if not (isinstance(r, dict) and r.get("has_next_page")) or not data or page > 60:
                    break
                page += 1
            # albums
            ap = 1
            while True:
                try:
                    r = self.ap.artist_albums(a["id"], page=ap)
                except AparatError as e:
                    break
                data = r.get("data") if isinstance(r, dict) else r
                data = data or []
                for al in data:
                    if not al.get("id"):
                        continue
                    self.db.execute("""INSERT INTO apm_albums(id,slug,title,title_fa,title_en,image,artist_id,tracks_count,created_at)
                         VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET title=excluded.title, tracks_count=MAX(apm_albums.tracks_count, COALESCE(excluded.tracks_count,0))""",
                                     (al["id"], al.get("slug"), al.get("title"), al.get("title_fa"), al.get("title_en"), al.get("image"), a["id"], int(al.get("tracks_count") or 0), int(time.time())))
                if not (isinstance(r, dict) and r.get("has_next_page")) or not data or ap > 20:
                    break
                ap += 1
            self.db.execute("update apm_artists set scanned=1, scanned_at=? where id=?", (int(time.time()), a["id"]))
            if i % 5 == 0:
                self.log(f"artist {i}/{len(rows)} {a['name_fa'] or a['name']} | tracks={self.db.execute('select count(*) from tracks where source=\"aparat\"').fetchone()[0]}")
        self.ph_album_tracks()

    def ph_album_tracks(self):
        rows = self.db.execute("select * from apm_albums where fetched=0 order by tracks_count desc").fetchall()
        self.log("album tracks:", len(rows))
        for i, al in enumerate(rows):
            for page in range(1, 15):
                try:
                    r = self.ap.album_tracks(al["id"], page=page)
                except AparatError as e:
                    break
                data = r.get("data") if isinstance(r, dict) else r
                data = data or []
                for t in data:
                    if t.get("id"):
                        self.save_track(t)
                if not (isinstance(r, dict) and r.get("has_next_page")) or not data:
                    break
            self.db.execute("update apm_albums set fetched=1 where id=?", (al["id"],))
            if i % 10 == 0:
                self.log(f"album {i}/{len(rows)} {al['id']}")

    def ph_stats(self):
        q = lambda s: self.db.execute(s).fetchone()[0]
        print(json.dumps({
            "apm_artists": q("select count(*) from apm_artists"),
            "apm_artists_scanned": q("select count(*) from apm_artists where scanned=1"),
            "apm_albums": q("select count(*) from apm_albums"),
            "apm_albums_fetched": q("select count(*) from apm_albums where fetched=1"),
            "apm_playlists": q("select count(*) from apm_playlists"),
            "apm_tracks": q("select count(*) from tracks where source='aparat'"),
            "apm_lyrics": q("select count(*) from lyrics where source='aparat'"),
            "apm_synced": q("select count(*) from lyrics where source='aparat' and synced <> ''"),
        }, ensure_ascii=False))

    def ph_diff(self):
        path = self.args.export
        main = json.load(open(path, encoding="utf-8"))
        def key(title, artist):
            return norm(f"{title}") + "|" + norm(f"{artist}")
        have = set()
        for r in main:
            have.add(norm(r.get("title") or "") + "|" + norm(r.get("artistName") or ""))
        rows = self.db.execute("select uid, title, artist_names, has_lyrics, album from tracks where source='aparat'").fetchall()
        new = 0; matched = 0; new_artists = set(); dup_artist_hit = 0
        for uid, title, anames, hl, album in rows:
            names = json.loads(anames or "[]")
            artist = names[0] if names else ""
            k = key(title, artist)
            if k in have:
                matched += 1
            else:
                new += 1
                new_artists.add(norm(artist))
        apm_artists_all = {norm(r[0] or "") for r in self.db.execute("select name_fa from apm_artists").fetchall()}
        main_artists = {norm(r.get("artistName") or "") for r in main}
        print(json.dumps({
            "aparat_tracks": len(rows),
            "matched_in_main_db": matched,
            "new_tracks": new,
            "new_artists_in_aparat_not_in_main": len(new_artists - main_artists),
            "aparat_artists_total": len(apm_artists_all),
            "aparat_artists_new_vs_main": len(apm_artists_all - main_artists),
        }, ensure_ascii=False))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("phase")
    ap.add_argument("--limit", type=int, default=0)
    ap.add_argument("--bigrams", type=int, default=0)
    ap.add_argument("--export", default="")
    args = ap.parse_args()
    s = Scan(args)
    fn = {
        "seeds": s.ph_seeds, "home": s.ph_home, "categories": s.ph_categories,
        "playlists": s.ph_playlists, "scan-artists": s.ph_scan_artists,
        "album-tracks": s.ph_album_tracks, "stats": s.ph_stats, "diff": s.ph_diff,
    }.get(args.phase)
    if not fn:
        ap.error("unknown phase")
    fn()
    s.ph_stats()


if __name__ == "__main__":
    main()
