#!/usr/bin/env python3
"""Batch-import Aparat Music tracks into the main Kanzhe Postgres, in a loop.

Each round: build SQL for the next 3000 candidates (dedupe in import_aparat.py), apply it on the
Iran server through psql, remember the sourceIds, repeat until nothing is left.
"""
import json, os, re, subprocess, sys, time

HERE = os.path.dirname(os.path.abspath(__file__))
SCRATCH = r"C:\Users\Ahmad\AppData\Local\hermes\cache\scratch"
SQL = os.path.join(SCRATCH, "aparat_batch.sql")
IDS = os.path.join(SCRATCH, "main_aparat_ids.txt")
BATCH = 3000
SSH = ["ssh", "-o", "BatchMode=yes", "-o", "ConnectTimeout=20", "-o", "HostKeyAlgorithms=ssh-ed25519",
       "-o", "StrictHostKeyChecking=no", "-o", "UserKnownHostsFile=/dev/null", "root@193.151.152.85"]


def log(*a):
    print(time.strftime("%H:%M:%S"), *a, flush=True)


def main():
    rounds = int(sys.argv[1]) if len(sys.argv) > 1 else 100
    for r in range(rounds):
        p = subprocess.run([sys.executable, os.path.join(HERE, "import_aparat.py"), "--limit", str(BATCH),
                            "--sql-out", SQL], capture_output=True, text=True, cwd=r"D:\mymusic")
        out = p.stdout.strip().splitlines()
        if p.returncode != 0:
            log("import failed", p.stderr[-500:]); break
        stats = None
        for line in out:
            if line.startswith("{"):
                try:
                    d = json.loads(line)
                    if "to_import" in d:
                        stats = d
                except Exception:
                    pass
        log(f"round {r}: {stats}")
        if not stats or stats.get("to_import", 0) == 0:
            break
        q = None
        for attempt in range(3):
            with open(SQL, "rb") as f:
                q = subprocess.run(SSH + ["docker exec -i music-postgres-1 sh -c 'psql -U \"$POSTGRES_USER\" -d \"$POSTGRES_DB\" -v ON_ERROR_STOP=1 -q'"],
                                   stdin=f, capture_output=True, text=True, timeout=900)
            if q.returncode == 0:
                break
            log(f"psql attempt {attempt+1} failed:", (q.stderr or "")[-200:].replace("\n", " "))
            time.sleep(10 + attempt * 10)
        if q is None or q.returncode != 0:
            log("psql failed after retries"); break
        # remember imported sourceIds so the next round skips them
        src = open(SQL, encoding="utf-8").read()
        ids = set(re.findall(r"'(apm-[A-Za-z0-9]+)'", src))
        have = set()
        if os.path.exists(IDS):
            have = {l.strip() for l in open(IDS, encoding="utf-8") if l.strip()}
        have |= ids
        open(IDS, "w", encoding="utf-8").write("\n".join(sorted(have)) + "\n")
        log(f"  applied +{len(ids)} ids, total known {len(have)}")
        time.sleep(1)
    log("done")


if __name__ == "__main__":
    main()
