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
OUT="$ROOT/$DEST"

mkdir -p "$OUT"

echo "→ database"
pg_dump --no-owner --clean --if-exists "$DATABASE_URL" | gzip -9 > "$OUT/jamio-db-$STAMP.sql.gz"

echo "→ media"
if [ -d "$ROOT/$MEDIA_DIR" ]; then
  tar -C "$ROOT/$MEDIA_DIR" -czf "$OUT/jamio-media-$STAMP.tar.gz" .
else
  echo "  (no $MEDIA_DIR — skipping)"
fi

echo "→ checksums"
( cd "$OUT" && shasum -a 256 jamio-*-"$STAMP".* > "jamio-$STAMP.sha256" 2>/dev/null || sha256sum jamio-*-"$STAMP".* > "jamio-$STAMP.sha256" )

# Keep the last N archives; anything older is deleted oldest-first (the db
# dump, its media archive and the per-stamp checksum file together).
ls -1t "$OUT"/jamio-db-*.sql.gz 2>/dev/null | tail -n +$((KEEP + 1)) | while read -r old; do
  echo "  pruning $(basename "$old")"
  stamp="${old##*/jamio-db-}"; stamp="${stamp%.sql.gz}"
  rm -f "$old" "${old/jamio-db-/jamio-media-}" "$OUT/jamio-$stamp.sha256" || true
done

echo "done → $OUT"
ls -lh "$OUT" | tail -n 4
