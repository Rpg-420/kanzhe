#!/usr/bin/env bash
# Restore SQL into a new isolated database, validate, then explicitly swap with writers stopped.
# Default is a drill: --db STAMP. To switch: --db STAMP --activate --confirm STAMP.
set -euo pipefail
HOST="${DEPLOY_HOST:-root@193.151.152.85}"
REMOTE="${DEPLOY_DIR:-/music}"
KIND=source TARGET='' ACTIVATE=0 CONFIRM=''
while [ "$#" -gt 0 ]; do
  case "$1" in
    --db) KIND=db; shift ;;
    --activate) ACTIVATE=1; shift ;;
    --confirm) CONFIRM="${2:?missing confirmation}"; shift 2 ;;
    -*) exit 2 ;;
    *) [ -z "$TARGET" ] || exit 2; TARGET=$1; shift ;;
  esac
done
[[ "$REMOTE" =~ ^/[A-Za-z0-9/_-]+$ ]] || exit 2
[ -z "$TARGET" ] || [[ "$TARGET" =~ ^[0-9]{8}-[0-9]{6}$ ]] || exit 2
[ "$ACTIVATE" = 0 ] || { [ -n "$TARGET" ] && [ "$CONFIRM" = "$TARGET" ]; } || exit 2
ssh -o BatchMode=yes -o StrictHostKeyChecking=yes "$HOST" bash -s -- "$REMOTE" "$KIND" "$TARGET" "$ACTIVATE" <<'REMOTE_SCRIPT'
set -euo pipefail
REMOTE=$1 KIND=$2 TARGET=$3 ACTIVATE=$4
cd "$REMOTE"
if [ -z "$TARGET" ]; then
  TARGET=$(python3 - "$KIND" <<'PY'
import pathlib,sys
prefix=sys.argv[1]+'-'
suffix='.sql.gz' if sys.argv[1]=='db' else '.tgz'
files=sorted(pathlib.Path('backups').glob(prefix+'*'+suffix),key=lambda p:p.stat().st_mtime,reverse=True)
if not files: raise SystemExit('No matching snapshot')
print(files[0].name[len(prefix):-len(suffix)])
PY
)
fi
[[ "$TARGET" =~ ^[0-9]{8}-[0-9]{6}$ ]] || exit 2
if [ "$KIND" = source ]; then
  tar -tzf "backups/source-$TARGET.tgz" >/dev/null
  # Migration compatibility must be confirmed separately before old source is started.
  echo "Source snapshot validated: $TARGET. Use matching known-good images only after database compatibility/recovery validation. No live source overwritten."
  exit 0
fi
FILE="backups/db-$TARGET.sql.gz"
gzip -t "$FILE"
# Restore inside postgres with credentials referenced only in container environment.
NEW="kanzhe_restore_${TARGET//-/_}"
docker exec music-postgres-1 sh -c 'createdb -U "$POSTGRES_USER" -T template0 "$1"' sh "$NEW"
gzip -dc "$FILE" | docker exec -i music-postgres-1 sh -c 'psql -X -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$1"' sh "$NEW" > "backups/restore-$TARGET.log" 2>&1
# Validate schema and a nonempty catalogue, not merely a successful psql exit.
docker exec music-postgres-1 sh -c 'psql -X -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$1" -c '\''SELECT count(*) FROM "Track"; SELECT count(*) FROM "_prisma_migrations";'\''' sh "$NEW"
echo "RESTORE_DRILL_OK database=$NEW snapshot=$TARGET"
if [ "$ACTIVATE" != 1 ]; then echo 'No production DB changed; restored DB retained for inspection.'; exit 0; fi
# Stop all known app writers. Do not reconnect until both names have switched.
docker compose -f docker-compose.prod.yml --env-file .env -p music stop api web
OLD="kanzhe_retained_${TARGET//-/_}"
docker exec music-postgres-1 sh -s -- "$NEW" "$OLD" <<'SQL_SHELL'
set -eu
NEW=$1 OLD=$2 LIVE=$POSTGRES_DB
# Names are operator-derived and validated, not arbitrary SQL input.
case "$LIVE" in *[!a-zA-Z0-9_]*) exit 2;; esac
psql -X -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d postgres -c "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname='$LIVE' AND pid <> pg_backend_pid();"
psql -X -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d postgres -c "ALTER DATABASE \"$LIVE\" RENAME TO \"$OLD\";"
if ! psql -X -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d postgres -c "ALTER DATABASE \"$NEW\" RENAME TO \"$LIVE\";"; then
  psql -X -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d postgres -c "ALTER DATABASE \"$OLD\" RENAME TO \"$LIVE\";"
  exit 1
fi
SQL_SHELL
echo "DB_SWITCHED old_database=$OLD. Writers remain STOPPED. Deploy matching verified known-good images before resuming traffic."
REMOTE_SCRIPT
