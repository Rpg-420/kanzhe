#!/usr/bin/env python3
"""Weekly freshness run for the Aparat catalogue.

1. Re-exports the dedupe helpers (main_tracks.json / main_artists.csv /
   main_aparat_ids.txt) from the production DB, because the importer compares
   against them and they go stale as new rows land.
2. Pulls Aparat's current home shelves (featured/recommended) into
   catalog.sqlite — new releases and trending tracks show up there first.
3. Runs the normal import loop so those tracks reach the API/DB (up to N rounds
   of 3,000 rows; the loop stops on its own when there is nothing new).

Run from D:/mymusic/tools/music-catalog (or anywhere; paths are absolute below):
    python tools/music-catalog/freshness.py
"""
from __future__ import annotations

import json
import os
import subprocess
import sys
import tempfile
import time

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = tempfile.gettempdir()  # import_aparat.py reads main_*.json from plain tempdir
SSH_BASE = [
    "ssh", "-o", "BatchMode=yes", "-o", "ConnectTimeout=20",
    "-o", "HostKeyAlgorithms=ssh-ed25519", "-o", "StrictHostKeyChecking=no",
    "-o", "UserKnownHostsFile=/dev/null", "root@193.151.152.85",
]
PSQL = ["docker", "exec", "music-postgres-1", "psql", "-U", "kanzhe", "-d", "kanzhe", "-Atc"]


def log(*a):
    print(f"[fresh {time.strftime('%H:%M:%S')}]", *a, flush=True)


def psql(sql: str, timeout: int = 300) -> str:
    cmd = SSH_BASE + [" ".join(PSQL) + " " + json.dumps(sql)]
    p = subprocess.run(cmd, capture_output=True, timeout=timeout)
    if p.returncode != 0:
        raise SystemExit("psql failed: " + p.stderr.decode("utf-8", "replace")[:300])
    return p.stdout.decode("utf-8", "replace")


def export_helpers() -> None:
    raw = psql("""select coalesce(json_agg(json_build_object('title', title, 'artistName', "artistName")), '[]') from "Track" """)
    data = json.loads(raw)
    with open(os.path.join(OUT, "main_tracks.json"), "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False)
    cmd = SSH_BASE + ['docker exec music-postgres-1 psql -U kanzhe -d kanzhe -c "COPY (select id, name, slug from \\"Artist\\") TO STDOUT WITH CSV HEADER"']
    p = subprocess.run(cmd, capture_output=True, timeout=180)
    open(os.path.join(OUT, "main_artists.csv"), "wb").write(p.stdout)
    raw = psql("""select "sourceId" from "Track" where source='APARAT' and "sourceId" is not null""")
    ids = [l.strip() for l in raw.splitlines() if l.strip()]
    open(os.path.join(OUT, "main_aparat_ids.txt"), "w", encoding="utf-8").write("\n".join(ids) + "\n")
    log(f"helpers exported: tracks={len(data)} aparat_ids={len(ids)}")


def main() -> int:
    os.chdir(HERE)
    export_helpers()
    log("scanning Aparat home shelves…")
    subprocess.run([sys.executable, "-u", "apm_scan.py", "home"], check=False, timeout=900)
    log("importing new tracks into the API DB…")
    subprocess.run([sys.executable, "-u", "import_loop.py", "3"], check=False, timeout=1800)
    log("done")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
