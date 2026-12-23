#!/usr/bin/env python3
"""Kanzhe music-catalog crawler.

Phases (all idempotent, resumable):
  init                      create schema
  artists [--lang persian|foreign]   full artist list -> artists table
  artist-tracks [--limit N]          tracks for artists not crawled yet (by tracks_count desc)
  newest / trending                  newest + chart tracks (persian+foreign)
  collections                        collection categories + curated/user playlists
  collection-tracks [--limit N] [--pages P]   tracks for playlists not fetched yet (biggest first)
  lyrics [--limit N]                 LRCLIB synced lyrics for tracks without lyrics
  resolve [--limit N]                mint s1/s2 CDN signature for tracks with audio_hash
  enrich [--limit N]                 Deezer + iTunes metadata (ISRC / cover / album)
  stats                              print store stats
  run-all [--minutes N]              orchestrate phases until the minute budget is spent

Token: --token-file (default $MCAT_MELODIFY_TOKEN_FILE) or env MCAT_MELODIFY_TOKEN/USER_ID/DEVICE_TOKEN.
"""
import argparse, json, os, sys, time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from store import Store, norm
from sources.melodify import Melodify, MelodifyError
from sources import public

EFAULT_TOKEN_FILE = r"C:\Users\Ahmad\AppData\Local\hermes\cache\scratch\melodify_tok.json"


def load_melodify(args):
    tf = args.token_file or os.environ.get("MCAT_MELODIFY_TOKEN_FILE") or EFAULT_TOKEN_FILE
    if os.path.exists(tf):
        st = json.load(open(tf, encoding="utf-8"))
        return Melodify(st["token"], st["uid"], st["device_token"])
    return Melodify(os.environ["MCAT_MELODIFY_TOKEN"], os.environ["MCAT_MELODIFY_USER_ID"],
                    os.environ["MCAT_MELODIFY_DEVICE_TOKEN"])


class Crawler:
    def __init__(self, args):
        self.args = args
        self.store = Store()
        self.m = load_melodify(args)
        self.started = time.time()

    # ---------- helpers ----------
    def log(self, *a):
        print(f"[{int(time.time() - self.started):5d}s]", *a, flush=True)

    def budget_left(self):
        if not self.args.minutes:
            return 3600
        return self.args.minutes * 60 - (time.time() - self.started)

    def store_track(self, t: dict) -> str:
        uid = f"melodify:{t['id']}"
        artists = [a.get("name") for a in (t.get("artists") or []) if a.get("name")]
        self.store.upsert_track(
            uid=uid, source="melodify", source_id=t["id"], title=t.get("title") or "",
            artist_names=artists, album=t.get("album") if isinstance(t.get("album"), str) else None,
            duration=t.get("duration"), cover=t.get("image_large") or t.get("image"),
            audio_hash=Melodify.track_hash(t),
            has_lyrics=bool((t.get("lyric") or {}).get("has_lyric")),
            is_demo=bool(t.get("is_demo")), downloadable=t.get("downloadable"),
            alt_title=t.get("download_title") or None)
        return uid

    def store_tracks(self, tracks):
        uids = []
        for t in tracks:
            try:
                uids.append(self.store_track(t))
            except Exception as e:
                self.log("track error", e)
        self.store.commit()
        return uids

    # ---------- phases ----------
    def ph_artists(self):
        lang = self.args.lang or "persian"
        off, added = 0, 0
        while True:
            r = self.m.artists(language=lang, offset=off, limit=100)
            items = r.get("artists") or []
            for a in items:
                self.store.upsert_artist(f"melodify:{a['id']}", "melodify", a["id"], a.get("name") or "",
                                        a.get("image_large") or a.get("image"), a.get("followers_count"),
                                        a.get("tracks_count") or 0, a.get("play_count"))
                added += 1
            self.store.commit()
            self.log(f"artists[{lang}] off={off} +{len(items)} (remaining={r.get('remaining')})")
            if r.get("end") or not items or self.budget_left() < 5:
                break
            off += len(items)
            time.sleep(0.25)
        self.store.meta_set(f"artists_done_{lang}", True)
        return added

    def ph_artist_tracks(self):
        limit = self.args.limit or 10_000
        rows = self.store.db.execute(
            "SELECT * FROM artists WHERE source='melodify' AND tracks_crawled=0 ORDER BY tracks_count DESC LIMIT ?",
            (limit,)).fetchall()
        self.log(f"artist-tracks: {len(rows)} artists queued")
        for i, a in enumerate(rows):
            if self.budget_left() < 10:
                self.log("budget out"); break
            off, total = 0, 0
            try:
                while True:
                    r = self.m.artist_tracks(int(a["source_id"]), offset=off, sort_by="popular")
                    tracks = r.get("tracks") or []
                    self.store_tracks(tracks)
                    total += len(tracks)
                    if r.get("end") or not tracks or off > 400:
                        break
                    off += len(tracks)
                self.store.db.execute("UPDATE artists SET tracks_crawled=? WHERE uid=?", (total, a["uid"]))
                self.store.commit()
            except Exception as e:
                self.log("artist err", a["source_id"], e)
            if i % 10 == 0:
                self.log(f"artist-tracks {i}/{len(rows)} {a['name']} +{total} | tracks={self.store.count('tracks')}")
            time.sleep(0.2)
        return True

    def ph_newest(self):
        for lang in ("persian", "foreign"):
            for featured in (0, 1):
                off = 0
                while True:
                    r = self.m.newest(language=lang, featured=featured, offset=off)
                    tracks = r.get("tracks") or []
                    self.store_tracks(tracks)
                    if r.get("end") or not tracks or off > 600 or self.budget_left() < 10:
                        break
                    off += len(tracks)
                    time.sleep(0.3)
                    self.log(f"newest[{lang}] f{featured} off={off} tracks={self.store.count('tracks')}")
        return True

    def ph_trending(self):
        for lang in ("persian", "foreign"):
            for typ in ("week", "month"):
                r = self.m.trending(typ=typ, language=lang)
                tracks = r.get("tracks") or []
                self.store_tracks(tracks)
                pid = f"chart:{lang}:{typ}"
                self.store.upsert_playlist(pid, "melodify", pid, f"ترند {'هفته' if typ == 'week' else 'ماه'} — {'فارسی' if lang == 'persian' else 'خارجی'}",
                                           None, "chart", None, len(tracks))
                self.store.add_playlist_tracks(pid, [f"melodify:{t['id']}" for t in tracks])
                self.store.commit()
                self.log(f"trending[{lang}:{typ}] {len(tracks)}")
                time.sleep(0.3)
        return True

    def ph_collections(self):
        ch = self.m.collection_home()
        cats = []
        for key in ("persian", "foreign"):
            for c in ch.get(key) or []:
                cats.append((c.get("id"), c.get("title"), key))
        sp = ch.get("special")
        if isinstance(sp, dict) and sp.get("id"):
            cats.append((sp["id"], sp.get("title"), "special"))
        found = 0
        seen_cat = set()

        def walk_category(cid, title, grp):
            """Recursively walk a category: children categories + its own collections."""
            nonlocal found
            if cid in seen_cat:
                return
            seen_cat.add(cid)
            # children (sub-categories)
            off = 0
            while True:
                try:
                    r = self.m.call("/getCollectionCategoryChildren", {"collection_category_id": cid, "offset": off})
                except Exception as e:
                    self.log("cat-children err", cid, e)
                    break
                kids = r.get("data") or []
                for k in kids:
                    if k.get("id"):
                        walk_category(k["id"], k.get("title") or k.get("header") or title, grp)
                if r.get("end") or not kids or off > 200:
                    break
                off += len(kids)
                time.sleep(0.2)
            # own collections
            off = 0
            while True:
                try:
                    r = self.m.category_collections(cid, offset=off)
                except Exception as e:
                    self.log("cat err", cid, e)
                    break
                cols = r.get("collections") or []
                for c in cols:
                    if not c.get("id"):
                        continue
                    self.store.upsert_playlist(f"melodify:collection:{c['id']}", "melodify", c["id"],
                                               c.get("title") or "", c.get("image_large") or c.get("image"),
                                               "curated", title, c.get("tracks_count") or 0)
                    found += 1
                self.store.commit()
                if r.get("end") or not cols or off > 400:
                    break
                off += len(cols)
                time.sleep(0.2)

        for cid, title, grp in cats:
            walk_category(cid, title, grp)
            self.log(f"collection category {cid} ({title}): running total {found}")
        # user (social) playlists from collection_sections
        for sec in ch.get("collection_sections") or []:
            for c in sec.get("collections") or []:
                if c.get("id"):
                    self.store.upsert_playlist(f"melodify:user:{c['id']}", "melodify", c["id"],
                                               c.get("title") or "", c.get("image_large") or c.get("image"),
                                               "user", sec.get("title"), c.get("tracks_count") or 0)
        self.store.commit()
        self.log(f"collections done: {found} curated")
        return True

    def ph_collection_tracks(self):
        limit = self.args.limit or 15
        pages = self.args.pages or 12
        rows = self.store.db.execute(
            """SELECT * FROM playlists WHERE source='melodify' AND kind='curated' AND fetched=0
               ORDER BY tracks_count DESC LIMIT ?""", (limit,)).fetchall()
        self.log(f"collection-tracks: {len(rows)} playlists")
        for p in rows:
            if self.budget_left() < 10:
                break
            off, got = 0, 0
            for page in range(pages):
                try:
                    r = self.m.collection_tracks(int(p["source_id"]), offset=off)
                except Exception as e:
                    self.log("col err", p["source_id"], e); break
                tracks = r.get("tracks") or []
                if not tracks:
                    break
                uids = self.store_tracks(tracks)
                self.store.add_playlist_tracks(p["pid"], uids)
                self.store.commit()
                got += len(tracks)
                if r.get("end"):
                    break
                off += len(tracks)
                time.sleep(0.25)
            self.log(f"playlist {p['source_id']} '{p['title'][:30]}' +{got} | tracks={self.store.count('tracks')}")
        return True

    def ph_lyrics(self):
        from store import norm as _norm

        def score(c, title, artist, duration):
            tn = _norm(c.get("trackName") or c.get("name") or "")
            an = _norm(c.get("artistName") or "")
            t, a = _norm(title), _norm(artist)
            s = 0
            if t and tn and (t in tn or tn in t):
                s += 2
            if a and an and (a in an or an in a):
                s += 2
            d = c.get("duration") or 0
            if duration and d and abs(d - duration) <= 3:
                s += 3
            if c.get("syncedLyrics"):
                s += 1
            return s

        limit = self.args.limit or 200
        rows = self.store.db.execute(
            """SELECT t.uid, t.title, t.alt_title, t.artist_names, t.album, t.duration FROM tracks t
               LEFT JOIN lyrics l ON l.uid=t.uid
               WHERE l.uid IS NULL ORDER BY t.created_at DESC LIMIT ?""", (limit,)).fetchall()
        self.log(f"lyrics: {len(rows)} queued")
        got = 0
        for i, t in enumerate(rows):
            if self.budget_left() < 5:
                break
            try:
                artists = json.loads(t["artist_names"] or "[]")
                artist = artists[0] if artists else ""
                queries = [t["alt_title"], t["title"]]
                cand = []
                for q in queries:
                    if not q:
                        continue
                    cand = public.lrclib_search(q, artist) or public.lrclib_search(q) or []
                    if cand:
                        break
                if cand:
                    best = max(cand, key=lambda c: score(c, t["alt_title"] or t["title"], artist, t["duration"]))
                    if score(best, t["alt_title"] or t["title"], artist, t["duration"]) >= 4:
                        synced = best.get("syncedLyrics") or ""
                        plain = best.get("plainLyrics") or ""
                        if synced or plain:
                            self.store.set_lyrics(t["uid"], "lrclib", synced, plain)
                            got += 1
            except Exception as e:
                self.log("lyric err", e)
            if i % 25 == 0:
                self.log(f"lyrics {i}/{len(rows)} got={got}")
            time.sleep(0.45)
        self.log(f"lyrics done +{got}")
        return True

    def ph_resolve(self):
        limit = self.args.limit or 200
        rows = self.store.db.execute(
            """SELECT uid, audio_hash FROM tracks WHERE audio_hash IS NOT NULL AND audio_sig IS NULL
               ORDER BY created_at DESC LIMIT ?""", (limit,)).fetchall()
        self.log(f"resolve: {len(rows)} tracks")
        got = 0
        for i, t in enumerate(rows):
            if self.budget_left() < 5:
                break
            try:
                # handle URL needs the signed query: ?type=pwa&melodify_token=<uid>&download_token=<token>&stamp<ms>
                handle = (f"https://cdn.melodify.pw/handle/v2/tracks/{t['audio_hash']}/320/{self.m.dtoken}"
                          f"?type=pwa&melodify_token={self.m.uid}&download_token={self.m.token}&stamp{int(time.time() * 1000)}")
                loc = self.m.handle_location(handle)
                # Location: https://s1-cdn.melodify.pw/serve/v1/track/<hash>/<sig40>/track_<q>.mp3
                # The hash in the Location can differ from the request hash (server canonicalises it),
                # so store BOTH — otherwise the minted sig 403s for those tracks.
                parts = loc.split("?")[0].rstrip("/").split("/")
                sig = parts[-2]
                loc_hash = parts[-3]
                if len(sig) == 40 and len(loc_hash) == 32:
                    self.store.db.execute("UPDATE tracks SET audio_sig=?, audio_hash=? WHERE uid=?",
                                          (sig, loc_hash, t["uid"]))
                    got += 1
                    if got % 20 == 0:
                        self.store.commit()
                if False:
                    self.store.set_audio_sig(t["uid"], sig)
                    got += 1
                    if got % 20 == 0:
                        self.store.commit()
            except Exception as e:
                self.log("resolve err", e)
            if i % 25 == 0:
                self.log(f"resolve {i}/{len(rows)} got={got}")
        self.store.commit()
        self.log(f"resolve done +{got}")
        return True

    def ph_enrich(self):
        limit = self.args.limit or 100
        rows = self.store.db.execute(
            """SELECT uid, title, artist_names FROM tracks WHERE (isrc IS NULL OR isrc='')
               ORDER BY created_at DESC LIMIT ?""", (limit,)).fetchall()
        self.log(f"enrich: {len(rows)} tracks")
        got = 0
        for i, t in enumerate(rows):
            if self.budget_left() < 5:
                break
            artists = json.loads(t["artist_names"] or "[]")
            artist = artists[0] if artists else ""
            try:
                res = public.deezer_search(t["title"], artist, limit=1)
                if res and res[0].get("isrc"):
                    self.store.set_enrich(t["uid"], res[0]["isrc"], res[0].get("cover"), res[0].get("album"))
                    got += 1
                    self.store.commit()
            except Exception as e:
                self.log("enrich err", e)
            if i % 25 == 0:
                self.log(f"enrich {i}/{len(rows)} got={got}")
            time.sleep(0.15)
        self.log(f"enrich done +{got}")
        return True

    def ph_run_all(self):
        self.args.lang = "persian"
        self.ph_artists()
        if self.budget_left() > 30:
            self.ph_collections()
        if self.budget_left() > 30:
            self.ph_trending()
        if self.budget_left() > 30:
            self.ph_newest()
        if self.budget_left() > 30:
            self.ph_collection_tracks()
        if self.budget_left() > 30:
            self.ph_resolve()
        if self.budget_left() > 30:
            self.ph_lyrics()
        if self.budget_left() > 30:
            self.ph_artist_tracks()
        return True


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("phase")
    ap.add_argument("--lang", default=None)
    ap.add_argument("--limit", type=int, default=None)
    ap.add_argument("--pages", type=int, default=None)
    ap.add_argument("--minutes", type=int, default=None)
    ap.add_argument("--token-file", default=None)
    args = ap.parse_args()

    if args.phase == "init":
        s = Store(); print(json.dumps(s.stats(), ensure_ascii=False)); return
    if args.phase == "stats":
        s = Store(); print(json.dumps(s.stats(), ensure_ascii=False)); return

    c = Crawler(args)
    fn = {
        "artists": c.ph_artists,
        "artist-tracks": c.ph_artist_tracks,
        "newest": c.ph_newest,
        "trending": c.ph_trending,
        "collections": c.ph_collections,
        "collection-tracks": c.ph_collection_tracks,
        "lyrics": c.ph_lyrics,
        "resolve": c.ph_resolve,
        "enrich": c.ph_enrich,
        "run-all": c.ph_run_all,
    }.get(args.phase)
    if not fn:
        ap.error(f"unknown phase {args.phase}")
    fn()
    print("STATS", json.dumps(c.store.stats(), ensure_ascii=False), flush=True)


if __name__ == "__main__":
    main()
