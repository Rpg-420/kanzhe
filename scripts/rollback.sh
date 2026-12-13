#!/usr/bin/env bash
# Restore a source snapshot taken by scripts/deploy.sh.
#
#   scripts/rollback.sh                 # newest snapshot
#   scripts/rollback.sh 20261210-201500 # a specific one
#   scripts/rollback.sh --db 20261210-201500   # database dump instead of source
#
# Env: DEPLOY_HOST (default root@193.151.152.85), DEPLOY_DIR (/music)
set -euo pipefail

HOST="${DEPLOY_HOST:-root@193.151.152.85}"
REMOTE="${DEPLOY_DIR:-/music}"
KIND="source"
TARGET=""

while [ $# -gt 0 ]; do
  case "$1" in
    --db) KIND="db"; shift ;;
    -*) echo "unknown flag: $1" >&2; exit 2 ;;
    *) TARGET="$1"; shift ;;
  esac
done

ssh -o BatchMode=yes "$HOST" "
set -euo pipefail
cd $REMOTE
if [ -z '$TARGET' ]; then
  TARGET=\$(ls -1t backups/${KIND}-* | head -1 | sed -E 's#.*/${KIND}-##; s#\.(tgz|sql\.gz)##')
fi
if [ '$KIND' = 'source' ]; then
  FILE=backups/source-\$TARGET.tgz
  [ -f \"\$FILE\" ] || { echo \"no such snapshot: \$FILE\" >&2; exit 1; }
  tar -xzf \"\$FILE\" -C $REMOTE
  echo \"→ restored \$FILE\"
  docker compose -f docker-compose.prod.yml --env-file $REMOTE/.env -p music up -d --build --no-deps api web
else
  FILE=backups/db-\$TARGET.sql.gz
  [ -f \"\$FILE\" ] || { echo \"no such dump: \$FILE\" >&2; exit 1; }
  echo \"→ restoring database from \$FILE (this overwrites current rows)\"
  gunzip -c \"\$FILE\" | docker exec -i music-postgres-1 psql -U jamio -d jamiomusic
  echo '→ database restored'
fi
"
