"""SQLite catalog store for the Kanzhe music-catalog pipeline."""
import json, os, sqlite3, time

DB_PATH = os.environ.get("MCAT_DB", os.path.join(os.path.dirname(os.path.abspath(__file__)), "catalog.sqlite"))

SCHEMA = """
PRAGMA journal_mode=WAL;
CREATE TABLE IF NOT EXISTS tracks (
  uid TEXT PRIMARY KEY,
  source TEXT NOT NULL,
  source_id TEXT NOT NULL,
  title TEXT,
  title_norm TEXT,
  artist_names TEXT,          -- JSON array
  album TEXT,
  duration INTEGER,
  cover TEXT,
  isrc TEXT,
  audio_hash TEXT,
  audio_sig TEXT,
  has_lyrics INTEGER DEFAULT 0,
  is_demo INTEGER DEFAULT 0,
  downloadable INTEGER,
  created_at INTEGER,
  updated_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_tracks_title ON tracks(title_norm);
CREATE INDEX IF NOT EXISTS idx_tracks_hash ON tracks(audio_hash);
CREATE TABLE IF NOT EXISTS artists (
  uid TEXT PRIMARY KEY,
  source TEXT,
  source_id TEXT,
  name TEXT,
  name_norm TEXT,
  image TEXT,
  followers TEXT,
  tracks_count INTEGER,
  play_count TEXT,
  tracks_crawled INTEGER DEFAULT 0,
  created_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_artists_count ON artists(tracks_count DESC);
CREATE TABLE IF NOT EXISTS playlists (
  pid TEXT PRIMARY KEY,
  source TEXT,
  source_id TEXT,
  title TEXT,
  cover TEXT,
  kind TEXT,                  -- curated | user | chart | smart
  subtitle TEXT,
  tracks_count INTEGER,
  fetched INTEGER DEFAULT 0,
  created_at INTEGER
);
CREATE TABLE IF NOT EXISTS playlist_tracks (
  pid TEXT,
  uid TEXT,
  position INTEGER,
  PRIMARY KEY (pid, uid)
);
CREATE INDEX IF NOT EXISTS idx_pt_uid ON playlist_tracks(uid);
CREATE TABLE IF NOT EXISTS lyrics (
  uid TEXT PRIMARY KEY,
  source TEXT,
  synced TEXT,
  plain TEXT,
  updated_at INTEGER
);
CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT);
"""


def norm(s: str) -> str:
    """Persian/Arabic normalisation for matching and search."""
    if not s:
        return ""
    s = s.replace("ي", "ی").replace("ك", "ک").replace("ة", "ه").replace("ۀ", "ه")
    for ch in "\u064b\u064c\u064d\u064e\u064f\u0650\u0651\u0652\u200c\u200f\u200e":
        s = s.replace(ch, " ")
    s = s.replace("آ", "ا").replace("أ", "ا").replace("إ", "ا")
    return " ".join(s.lower().split())


class Store:
    def __init__(self, path=DB_PATH):
        self.path = path
        # autocommit + long busy timeout: several crawler processes share this file
        self.db = sqlite3.connect(path, timeout=60, isolation_level=None)
        self.db.row_factory = sqlite3.Row
        self.db.execute("PRAGMA busy_timeout=60000")
        self.db.executescript(SCHEMA)
        self.db.commit()

    def close(self):
        self.db.commit()
        self.db.close()

    # ---- meta ----
    def meta_get(self, k, default=None):
        r = self.db.execute("SELECT v FROM meta WHERE k=?", (k,)).fetchone()
        return json.loads(r["v"]) if r else default

    def meta_set(self, k, v):
        self.db.execute("INSERT INTO meta(k,v) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v",
                        (k, json.dumps(v, ensure_ascii=False)))
        self.db.commit()

    # ---- artists ----
    def upsert_artist(self, uid, source, source_id, name, image=None, followers=None,
                      tracks_count=0, play_count=None):
        self.db.execute("""
            INSERT INTO artists(uid,source,source_id,name,name_norm,image,followers,tracks_count,play_count,created_at)
            VALUES(?,?,?,?,?,?,?,?,?,?)
            ON CONFLICT(uid) DO UPDATE SET
              name=excluded.name, name_norm=excluded.name_norm, image=COALESCE(excluded.image, artists.image),
              followers=COALESCE(excluded.followers, artists.followers),
              tracks_count=excluded.tracks_count, play_count=COALESCE(excluded.play_count, artists.play_count)
        """, (uid, source, str(source_id), name, norm(name), image, followers, int(tracks_count or 0),
              play_count, int(time.time())))

    # ---- tracks ----
    def upsert_track(self, uid, source, source_id, title, artist_names, album=None, duration=None,
                     cover=None, isrc=None, audio_hash=None, has_lyrics=False, is_demo=False,
                     downloadable=None, alt_title=None):
        now = int(time.time())
        names = artist_names if isinstance(artist_names, str) else json.dumps(artist_names or [], ensure_ascii=False)
        self.db.execute("""
            INSERT INTO tracks(uid,source,source_id,title,title_norm,artist_names,album,duration,cover,isrc,
                               audio_hash,has_lyrics,is_demo,downloadable,alt_title,created_at,updated_at)
            VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
            ON CONFLICT(uid) DO UPDATE SET
              title=excluded.title, title_norm=excluded.title_norm, artist_names=excluded.artist_names,
              alt_title=COALESCE(excluded.alt_title, tracks.alt_title),
              album=COALESCE(excluded.album, tracks.album), duration=COALESCE(excluded.duration, tracks.duration),
              cover=COALESCE(excluded.cover, tracks.cover), isrc=COALESCE(excluded.isrc, tracks.isrc),
              audio_hash=COALESCE(excluded.audio_hash, tracks.audio_hash),
              has_lyrics=MAX(tracks.has_lyrics, excluded.has_lyrics),
              is_demo=excluded.is_demo, downloadable=excluded.downloadable, updated_at=excluded.updated_at
        """, (uid, source, str(source_id), title, norm(title), names, album, duration, cover, isrc,
              audio_hash, int(bool(has_lyrics)), int(bool(is_demo)),
              None if downloadable is None else int(bool(downloadable)), alt_title, now, now))

    def set_audio_sig(self, uid, sig):
        self.db.execute("UPDATE tracks SET audio_sig=?, updated_at=? WHERE uid=?", (sig, int(time.time()), uid))

    def set_enrich(self, uid, isrc=None, cover=None, album=None):
        self.db.execute("""UPDATE tracks SET isrc=COALESCE(?, isrc), cover=COALESCE(?, cover),
                           album=COALESCE(?, album), updated_at=? WHERE uid=?""",
                        (isrc, cover, album, int(time.time()), uid))

    # ---- playlists ----
    def upsert_playlist(self, pid, source, source_id, title, cover=None, kind="curated",
                        subtitle=None, tracks_count=None):
        self.db.execute("""
            INSERT INTO playlists(pid,source,source_id,title,cover,kind,subtitle,tracks_count,created_at)
            VALUES(?,?,?,?,?,?,?,?,?)
            ON CONFLICT(pid) DO UPDATE SET title=excluded.title, cover=COALESCE(excluded.cover, playlists.cover),
              kind=excluded.kind, subtitle=COALESCE(excluded.subtitle, playlists.subtitle),
              tracks_count=COALESCE(excluded.tracks_count, playlists.tracks_count)
        """, (pid, source, str(source_id), title, cover, kind, subtitle, tracks_count, int(time.time())))

    def add_playlist_tracks(self, pid, uids):
        base = self.db.execute("SELECT COALESCE(MAX(position), -1)+1 AS p FROM playlist_tracks WHERE pid=?",
                               (pid,)).fetchone()["p"]
        rows = [(pid, u, base + i) for i, u in enumerate(uids)]
        self.db.executemany("INSERT OR IGNORE INTO playlist_tracks(pid,uid,position) VALUES(?,?,?)", rows)
        self.db.execute("UPDATE playlists SET fetched=1 WHERE pid=?", (pid,))

    # ---- lyrics ----
    def set_lyrics(self, uid, source, synced, plain):
        self.db.execute("""INSERT INTO lyrics(uid,source,synced,plain,updated_at) VALUES(?,?,?,?,?)
            ON CONFLICT(uid) DO UPDATE SET source=excluded.source, synced=excluded.synced,
              plain=excluded.plain, updated_at=excluded.updated_at""",
                        (uid, source, synced, plain, int(time.time())))

    def commit(self):
        self.db.commit()

    # ---- helpers ----
    def count(self, table):
        return self.db.execute(f"SELECT COUNT(*) c FROM {table}").fetchone()["c"]

    def stats(self):
        q = lambda s: self.db.execute(s).fetchone()[0]
        return {
            "tracks": self.count("tracks"),
            "artists": self.count("artists"),
            "playlists": self.count("playlists"),
            "playlist_tracks": self.count("playlist_tracks"),
            "lyrics": self.count("lyrics"),
            "sigs": q("SELECT COUNT(*) FROM tracks WHERE audio_sig IS NOT NULL"),
            "isrc": q("SELECT COUNT(*) FROM tracks WHERE isrc IS NOT NULL AND isrc != ''"),
        }
