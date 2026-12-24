#!/usr/bin/env python3
"""Import Aparat Music tracks (source='APARAT') into the main Kanzhe Postgres.

Pipeline:
  1. read aparat tracks from catalog.sqlite (source='aparat'), dedupe against the
     main DB export (latin title+artist), map artist names (en preferred), build rows
  2. run `npx tsx gen_search_fields.ts` so searchText/searchFold/slug come from the
     repo's canonical normaliser
  3. emit one SQL file: artists (upsert by name) + tracks (ON CONFLICT DO NOTHING)

Usage:
  python import_aparat.py --limit 20 --sql-out out.sql
  python import_aparat.py --all --sql-out out_all.sql
"""
import argparse, csv, json, os, re, sqlite3, subprocess, sys, unicodedata, uuid

HERE = os.path.dirname(os.path.abspath(__file__))
DB = os.path.join(HERE, "catalog.sqlite")
SCRATCH = r"C:\Users\Ahmad\AppData\Local\hermes\cache\scratch"
MAIN_TRACKS = os.path.join(SCRATCH, "main_tracks.json")
MAIN_ARTISTS = os.path.join(SCRATCH, "main_artists.csv")
MAIN_APARAT_IDS = os.path.join(SCRATCH, "main_aparat_ids.txt")


def lat(s):
    s = unicodedata.normalize("NFKD", s or "").encode("ascii", "ignore").decode()
    return re.sub(r"[^a-z0-9]", "", s.lower())


def norm_fa(s):
    return re.sub(r"\s+", " ", (s or "").replace("\u200c", " ").strip().lower())


def sql_lit(v):
    if v is None:
        return "NULL"
    s = str(v).replace("\x00", "")
    # keep every literal on one line: psql feeds this file line-wise in some shells
    s = s.replace("\r", " ").replace("\n", " ").replace("\\", "/")
    return "'" + s.replace("'", "''") + "'"


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--limit", type=int, default=0)
    ap.add_argument("--all", action="store_true")
    ap.add_argument("--sql-out", default=os.path.join(SCRATCH, "aparat_import.sql"))
    ap.add_argument("--dry-run", action="store_true")
    args = ap.parse_args()

    db = sqlite3.connect(DB, timeout=60)
    db.row_factory = sqlite3.Row

    main_tracks = json.load(open(MAIN_TRACKS, encoding="utf-8"))
    have_keys = set((lat(r.get("title")), lat((r.get("artistName") or "").split(",")[0])) for r in main_tracks)
    artists = {}
    with open(MAIN_ARTISTS, encoding="utf-8") as f:
        for r in csv.DictReader(f):
            artists[r["name"]] = {"id": r["id"], "slug": r["slug"]}

    used_slugs = {a["slug"] for a in artists.values()}
    have_apm = set()
    if os.path.exists(MAIN_APARAT_IDS):
        have_apm = {l.strip() for l in open(MAIN_APARAT_IDS, encoding="utf-8") if l.strip()}
    # fa -> (en, image, bio, likes)
    amap = {}
    for r in db.execute("select name_fa, name_en, name, image, bio, likes_count from apm_artists"):
        for k in (r["name_fa"], r["name"]):
            if k:
                amap[norm_fa(k)] = r

    rows = db.execute("""
        select t.uid, t.source_id, t.title, t.alt_title, t.artist_names, t.album, t.duration,
               t.cover, t.stream_url, t.quality, t.updated_at,
               l.synced as synced, l.plain as plain
        from tracks t left join lyrics l on l.uid = t.uid
        where t.source='aparat' and t.stream_url is not null
        order by t.duration >= 30 desc, t.updated_at desc
    """).fetchall()

    out_rows = []
    new_artists = {}
    skipped_dup = 0
    skipped_bad = 0
    for r in rows:
        if args.limit and len(out_rows) >= args.limit:
            break
        try:
            names = json.loads(r["artist_names"] or "[]")
        except Exception:
            names = []
        if not names or not r["stream_url"]:
            skipped_bad += 1
            continue
        if f"apm-{r['source_id']}" in have_apm:
            skipped_dup += 1
            continue
        a0 = amap.get(norm_fa(names[0]))
        a_en = (a0["name_en"] if a0 and a0["name_en"] else None) or (a0["name"] if a0 else None) or names[0]
        a_fa = (a0["name_fa"] if a0 else None) or names[0]
        title_en = r["alt_title"] or r["title"] or ""
        title = title_en.strip()
        artist_name = (a_en or "").strip()
        if not title or not artist_name:
            skipped_bad += 1
            continue
        if (lat(title), lat(artist_name.split(",")[0])) in have_keys:
            skipped_dup += 1
            continue
        have_keys.add((lat(title), lat(artist_name.split(",")[0])))
        key = artist_name.lower()
        if key not in artists and key not in new_artists:
            base = ("artist-" + re.sub(r"[^a-z0-9]+", "-", artist_name.lower()).strip("-"))[:80] or "artist"
            slug = base
            if slug in used_slugs:
                slug = f"{base}-{uuid.uuid4().hex[:6]}"
            used_slugs.add(slug)
            new_artists[key] = {
                "id": str(uuid.uuid4()), "name": artist_name,
                "slug": slug,
                "avatar": (a0["image"] if a0 else None),
                "bio": ((a0["bio"] or "").replace("\r", " ").replace("\n", " ")[:1200] if a0 else None),
            }
        out_rows.append({
            "id": str(uuid.uuid4()),
            "apmId": r["source_id"],
            "title": title,
            "artistName": artist_name,
            "artistFa": a_fa,
            "artistKey": key,
            "album": r["album"],
            "duration": int(r["duration"] or 0),
            "cover": r["cover"],
            "streamUrl": r["stream_url"],
            "quality": int(r["quality"] or 128),
            "synced": r["synced"] or None,
            "plain": r["plain"] or None,
            "sourceUrl": f"https://aparatmusic.com/tracks/{r['source_id']}",
        })

    print(json.dumps({"candidates": len(rows), "to_import": len(out_rows), "skipped_dup": skipped_dup,
                      "skipped_bad": skipped_bad, "new_artists": len(new_artists)}, ensure_ascii=False))

    # search fields via tsx
    in_json = os.path.join(SCRATCH, "aparat_rows.json")
    out_json = os.path.join(SCRATCH, "aparat_rows_fields.json")
    json.dump(out_rows, open(in_json, "w", encoding="utf-8"), ensure_ascii=False)
    if not args.dry_run:
        p = subprocess.run(["npx.cmd", "tsx", os.path.join(HERE, "gen_search_fields.ts"), in_json, out_json],
                           cwd=r"D:\mymusic", capture_output=True, text=True, timeout=900)
        if p.returncode != 0:
            print("tsx failed:", p.stderr[-800:], file=sys.stderr)
            sys.exit(1)
        print(p.stdout.strip()[:200])
        out_rows = json.load(open(out_json, encoding="utf-8"))
    else:
        for r in out_rows:
            r["slug"] = f"apm-{r['apmId']}"
            r["searchText"] = r["title"]
            r["searchFold"] = ""

    lines = ["BEGIN;"]
    art_ids = {}
    for a in new_artists.values():
        lines.append(
            "INSERT INTO \"Artist\" (id,name,slug,\"avatarUrl\",bio,verified) VALUES "
            f"({sql_lit(a['id'])},{sql_lit(a['name'])},{sql_lit(a['slug'])},{sql_lit(a['avatar'])},{sql_lit(a['bio'])},false) "
            "ON CONFLICT DO NOTHING;")
        art_ids[a["name"]] = a["id"]
    for r in out_rows:
        name = r["artistName"]
        aid_sql = f'(SELECT id FROM "Artist" WHERE name={sql_lit(name)})' 
        year = None
        lines.append(
            "INSERT INTO \"Track\" (id,slug,title,\"artistName\",\"artistId\",\"albumTitle\",\"coverUrl\",\"streamUrl\",duration,"
            "\"qualityBitrate\",source,\"sourceId\",\"sourceUrl\",\"hasMeasuredStream\",\"syncedLyrics\",\"searchText\",\"searchFold\","
            "\"hiddenFromPublic\",\"isFeatured\",\"createdAt\") VALUES ("
            f"{sql_lit(r['id'])},{sql_lit(r['slug'])},{sql_lit(r['title'])},{sql_lit(name)},{aid_sql},{sql_lit(r['album'])},"
            f"{sql_lit(r['cover'])},{sql_lit(r['streamUrl'])},{int(r['duration'])},{int(r['quality'])},'APARAT',"
            f"{sql_lit('apm-' + r['apmId'])},{sql_lit(r['sourceUrl'])},true,{sql_lit(r['synced'])},{sql_lit(r['searchText'])},"
            f"{sql_lit(r['searchFold'])},false,false,now()) ON CONFLICT DO NOTHING;")
    # count section of the script
    lines.insert(0, f"-- aparat import: artists={len(new_artists)} tracks={len(out_rows)}")
    lines.append("COMMIT;")
    open(args.sql_out, "w", encoding="utf-8").write("\n".join(lines) + "\n")
    print("sql written:", args.sql_out, os.path.getsize(args.sql_out))


if __name__ == "__main__":
    main()
