#!/usr/bin/env bash
# Back up the whole catalogue: the database plus the files the rows point at.
#
# A self-hosted instance is a Postgres database, the mirrored audio covers and the
# imported local media. Restoring the database without the media gives you rows
# that play nothing, so both halves are dumped, timestamped, and checksummed.
#
#   scripts/backup.sh [dest_dir]
#
# Env: DATABASE_URL (required), MEDIA_DIR (default apps/api/.media),
#      BACKUP_KEEP (default 7 — how many archives to keep)
set -euo pipefail

DEST="${1:-./backups}"
DATABASE_URL="${DATABASE_URL:?DATABASE_URL is required}"
MEDIA_DIR="${MEDIA_DIR:-apps/api/.media}"
KEEP="${BACKUP_KEEP:-7}"
STAMP="$(date +%Y%m%d-%H%M%S)"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
case "$DEST" in /*) OUT="$DEST" ;; *) OUT="$ROOT/$DEST" ;; esac
case "$MEDIA_DIR" in /*) MEDIA_ROOT="$MEDIA_DIR" ;; *) MEDIA_ROOT="$ROOT/$MEDIA_DIR" ;; esac
umask 077

mkdir -p "$OUT"

echo "→ database"
pg_dump --no-owner --clean --if-exists "$DATABASE_URL" | gzip -9 > "$OUT/kanzhe-db-$STAMP.sql.gz"

echo "→ media"
if [ -d "$MEDIA_ROOT" ]; then
  tar -C "$MEDIA_ROOT" -czf "$OUT/kanzhe-media-$STAMP.tar.gz" .
else
  echo "Required media directory absent: $MEDIA_ROOT" >&2
  exit 1
fi
gzip -t "$OUT/kanzhe-db-$STAMP.sql.gz"
tar -tzf "$OUT/kanzhe-media-$STAMP.tar.gz" >/dev/null

echo "→ checksums"
( cd "$OUT" && shasum -a 256 kanzhe-*-"$STAMP".* > "kanzhe-$STAMP.sha256" 2>/dev/null || sha256sum kanzhe-*-"$STAMP".* > "kanzhe-$STAMP.sha256" )

# Keep the last N archives; anything older is deleted oldest-first (the db
# dump, its media archive and the per-stamp checksum file together).
ls -1t "$OUT"/kanzhe-db-*.sql.gz 2>/dev/null | tail -n +$((KEEP + 1)) | while read -r old; do
  echo "  pruning $(basename "$old")"
  stamp="${old##*/kanzhe-db-}"; stamp="${stamp%.sql.gz}"
  rm -f "$old" "$OUT/kanzhe-media-$stamp.tar.gz" "$OUT/kanzhe-$stamp.sha256" || true
done

echo "done → $OUT"
ls -lh "$OUT" | tail -n 4
