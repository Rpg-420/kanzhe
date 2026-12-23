#!/usr/bin/env python3
"""Mirror cover images locally (site/covers/) so the archive does not depend on img.melodify.pw.

The big image variants (thumb-640 / thumb-500 / optimized) time out from Iran; the small
ones (thumb-200 / thumb-300) come back in <1s. This downloads the small variant for every
track, artist and playlist, stores it under site/covers/<sha1[:20]>.jpg and records the
local path in the DB (tracks.cover_local / artists.image_local / playlists.cover_local).
"""
import concurrent.futures, hashlib, os, sqlite3, sys, time, urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
DB = os.path.join(HERE, "catalog.sqlite")
COVERS = os.path.join(HERE, "site", "covers")
UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120"


def small(u):
    if not u:
        return ""
    return (u.replace("-thumb-640.", "-thumb-200.")
             .replace("-thumb-500.", "-thumb-300.")
             .replace("-optimized.", "-thumb-300."))


def fetch(url, dest, retries=2):
    if os.path.exists(dest) and os.path.getsize(dest) > 500:
        return True
    for i in range(retries + 1):
        try:
            req = urllib.request.Request(url)
            req.add_header("User-Agent", UA)
            with urllib.request.urlopen(req, timeout=20) as r:
                data = r.read()
            if len(data) > 500:
                tmp = dest + ".part"
                with open(tmp, "wb") as f:
                    f.write(data)
                os.replace(tmp, dest)
                return True
        except Exception:
            time.sleep(1 + i)
    return False


def ensure_cols(db):
    for table, col in (("tracks", "cover_local"), ("artists", "image_local"), ("playlists", "cover_local")):
        cols = [r[1] for r in db.execute(f"PRAGMA table_info({table})")]
        if col not in cols:
            db.execute(f"ALTER TABLE {table} ADD COLUMN {col} TEXT")
    db.commit()


def main():
    os.makedirs(COVERS, exist_ok=True)
    db = sqlite3.connect(DB, timeout=60)
    ensure_cols(db)

    jobs = []  # (table, key_col, key, url)
    for uid, cover in db.execute("SELECT uid, cover FROM tracks WHERE cover IS NOT NULL AND cover<>'' AND cover_local IS NULL"):
        jobs.append(("tracks", "uid", uid, small(cover)))
    for uid, img in db.execute("SELECT uid, image FROM artists WHERE image IS NOT NULL AND image<>'' AND image_local IS NULL"):
        jobs.append(("artists", "uid", uid, small(img)))
    for pid, cov in db.execute("SELECT pid, cover FROM playlists WHERE cover IS NOT NULL AND cover<>'' AND cover_local IS NULL"):
        jobs.append(("playlists", "pid", pid, small(cov)))

    dedup = {}
    for _, _, _, u in jobs:
        dedup[u] = hashlib.sha1(u.encode()).hexdigest()[:20] + ".jpg"
    print(f"covers to fetch: {len(jobs)} unique={len(dedup)}", flush=True)

    ok = 0
    t0 = time.time()
    with concurrent.futures.ThreadPoolExecutor(12) as ex:
        futs = {ex.submit(fetch, u, os.path.join(COVERS, name)): (u, name) for u, name in dedup.items()}
        done = 0
        for fut in concurrent.futures.as_completed(futs):
            u, name = futs[fut]
            if fut.result():
                ok += 1
            done += 1
            if done % 500 == 0:
                print(f"  {done}/{len(dedup)} ok={ok} {round(time.time()-t0)}s", flush=True)

    print("downloaded:", ok, "of", len(dedup), flush=True)
    # write local paths back to DB
    for table, key_col, key, u in jobs:
        name = dedup[u]
        if os.path.exists(os.path.join(COVERS, name)):
            db.execute(f"UPDATE {table} SET {'cover_local' if table != 'artists' else 'image_local'}=? WHERE {key_col}=?",
                       (name, key))
    db.commit()
    print("db updated", flush=True)


if __name__ == "__main__":
    main()
