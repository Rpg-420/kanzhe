#!/bin/bash
# Daily Postgres backup for the Kanzhe stack (cron: 03:30).
set -uo pipefail
ts=$(date +%Y%m%d-%H%M%S)
out=/music/backups/db-$ts.sql.gz
mkdir -p /music/backups

# `pipefail` + a non-empty/gzip-valid check: without them a failed pg_dump
# inside the pipe still exited 0 through gzip, so a truncated or empty file was
# reported as ok and the only backup copy looked healthy.
if docker exec music-postgres-1 pg_dump -U jamio jamiomusic | gzip > "$out.part" \
   && [ -s "$out.part" ] \
   && gzip -t "$out.part" 2>/dev/null; then
  mv "$out.part" "$out"
else
  rm -f "$out.part"
  echo "$(date) BACKUP FAILED"
  exit 1
fi
find /music/backups -name 'db-*.sql.gz' -mtime +14 -delete
echo "$(date) ok $(stat -c %s "$out") bytes $out"
