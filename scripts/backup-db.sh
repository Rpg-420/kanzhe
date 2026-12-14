#!/bin/bash
# Daily Postgres backup for the Kanzhe stack (cron: 03:30).
set -u
ts=$(date +%Y%m%d-%H%M%S)
out=/music/backups/db-$ts.sql.gz
docker exec music-postgres-1 pg_dump -U jamio jamiomusic | gzip > "$out.part" && mv "$out.part" "$out" || { rm -f "$out.part"; echo "$(date) BACKUP FAILED"; exit 1; }
find /music/backups -name 'db-*.sql.gz' -mtime +14 -delete
echo "$(date) ok $(stat -c %s "$out") bytes $out"
