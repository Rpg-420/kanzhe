#!/usr/bin/env bash
# Nightly storage backup orchestration for the Kanzhe stack (host cron).
# Run on the production host (needs docker). Does NOT print secrets.
#
# 1. copy the newest host DB dump into the api container's backups volume
# 2. encrypted offsite upload (DB dump + latest JSON snapshot) to Arvan S3
# 3. build + upload a recovery kit (encrypted DB/JSON set) and keep 7 days
# 4. cold copies (upload.am x3 accounts) of the latest DB dump and JSON snapshot
#
# The API container must carry KANZHE_OFFSITE_KEY, KANZHE_COLD_KEY,
# MEDIA_ARVAN_S3_* and MEDIA_COLD_UPLOADAM_TOKEN_ACC* (docker-compose.prod.yml).
set -euo pipefail

CONTAINER="${CONTAINER:-music-api-1}"
HOST_BACKUP_DIR="${HOST_BACKUP_DIR:-/music/backups}"
CBACK="/app/apps/api/backups"
S3_OFFSITE="${S3_OFFSITE:-s3://kanzhe-meta-backup/offsite}"
S3_KIT_BASE="${S3_KIT_BASE:-s3://kanzhe-meta-backup/recovery-kit}"
KEEP_OFFSITE="${KEEP_OFFSITE:-14}"
KEEP_KITS="${KEEP_KITS:-7}"
LOCK="/tmp/kanzhe-nightly-storage.lock"
TODAY="$(date +%Y-%m-%d)"

log() { echo "$(date -Is) $*"; }

if command -v flock >/dev/null 2>&1; then
  exec 9>"$LOCK"
  if ! flock -n 9; then
    log "already running; exiting"
    exit 0
  fi
fi

# 1) newest host DB dump -> container backups volume
LATEST_DUMP_HOST="$(ls -t "$HOST_BACKUP_DIR"/db-*.sql.gz 2>/dev/null | head -1 || true)"
if [ -z "$LATEST_DUMP_HOST" ]; then
  log "ERROR: no host db dump in $HOST_BACKUP_DIR"
  exit 1
fi
DUMP_NAME="$(basename "$LATEST_DUMP_HOST")"
if ! docker exec "$CONTAINER" test -f "$CBACK/$DUMP_NAME"; then
  # Stream as the container's own user: `docker cp` creates root-owned 0600
  # files that the node process cannot read (EACCES).
  docker exec -i "$CONTAINER" sh -c "umask 077; cat > '$CBACK/$DUMP_NAME'" < "$LATEST_DUMP_HOST"
fi
LATEST_JSON="$(docker exec "$CONTAINER" sh -lc "ls -t $CBACK/kanzhe-*.json 2>/dev/null | head -1" || true)"
if [ -z "$LATEST_JSON" ]; then
  log "ERROR: no JSON snapshot in container $CBACK"
  exit 1
fi
log "offsite: dump=$DUMP_NAME json=$(basename "$LATEST_JSON")"

# 2) offsite encrypted uploads (idempotent, verify-by-decrypt inside script)
docker exec "$CONTAINER" node /app/scripts/offsite-backup.mjs \
  --source "$CBACK/$DUMP_NAME" --dest "$S3_OFFSITE" --keep "$KEEP_OFFSITE" >> /var/log/kanzhe-nightly-storage.log
docker exec "$CONTAINER" node /app/scripts/offsite-backup.mjs \
  --source "$LATEST_JSON" --dest "$S3_OFFSITE" --keep "$KEEP_OFFSITE" >> /var/log/kanzhe-nightly-storage.log
docker exec "$CONTAINER" node /app/scripts/offsite-backup.mjs \
  --status --dest "$S3_OFFSITE" >> /var/log/kanzhe-nightly-storage.log

# 3) recovery kit (encrypted with KANZHE_OFFSITE_KEY/KANZHE_RECOVERY_KEY) + S3 upload
KIT_DIR="$CBACK/recovery-kits/$TODAY"
docker exec "$CONTAINER" sh -lc "set -e; d=$KIT_DIR; rm -rf \"\$d\"; mkdir -p \"\$d\"; \
  args=''; for f in \$(ls -t $CBACK/db-*.sql.gz 2>/dev/null | head -3); do args=\"\$args --db-dump \$f\"; done; \
  for f in \$(ls -t $CBACK/kanzhe-*.json 2>/dev/null | head -3); do args=\"\$args --json-backup \$f\"; done; \
  node /app/scripts/recovery-kit.mjs --out \"\$d\" \$args" >> /var/log/kanzhe-nightly-storage.log
docker exec "$CONTAINER" node /app/scripts/s3-upload-kit.mjs \
  --dir "$KIT_DIR" --dest "$S3_KIT_BASE/$TODAY" --keep "$KEEP_KITS" >> /var/log/kanzhe-nightly-storage.log

# 4) cold copies on all three upload.am accounts (latest DB dump + JSON)
for account in acc1 acc2 acc3; do
  for src in "$CBACK/$DUMP_NAME" "$LATEST_JSON"; do
    base="$(basename "$src")"
    docker exec "$CONTAINER" node /app/scripts/cold-copy.mjs \
      --file "$src" --account "$account" --state "$CBACK/cold-state-${base}-${account}.json" \
      >> /var/log/kanzhe-nightly-storage.log
  done
done

# local retention: container DB copies and kit build dirs
docker exec "$CONTAINER" sh -lc "find $CBACK -maxdepth 1 -name 'db-*.sql.gz' -mtime +14 -delete 2>/dev/null || true; \
  find $CBACK/recovery-kits -mindepth 1 -maxdepth 1 -type d -mtime +$KEEP_KITS -exec rm -rf {} + 2>/dev/null || true; \
  find $CBACK -maxdepth 1 -name 'cold-state-*.json' -mtime +2 -delete 2>/dev/null || true"

log "nightly storage backup complete"
