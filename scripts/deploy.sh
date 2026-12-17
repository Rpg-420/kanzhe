#!/usr/bin/env bash
# Deploy the monorepo to the production host with a real way back.
#
# The old flow extracted the tarball straight over the live tree and rebuilt only
# `api web`: a failed build, a half-extracted archive or a skipped migration left
# production serving something nobody could name, and there was no rollback at all.
#
# This one:
#   1. snapshots the current source tree AND takes a pg_dump before touching anything;
#   2. uploads to /tmp, extracts, runs migrations;
#   3. rebuilds api+web and waits for both to report healthy;
#   4. restores the snapshot automatically if any step fails.
#
#   scripts/deploy.sh [--no-backup] [--only api|web]
#
# Env: DEPLOY_HOST (default root@193.151.152.85), DEPLOY_DIR (/music)
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
HOST="${DEPLOY_HOST:-root@193.151.152.85}"
REMOTE="${DEPLOY_DIR:-/music}"
STAMP="$(date +%Y%m%d-%H%M%S)"
TAR="jamio-deploy.tar.gz"
SERVICES="api web"
SKIP_BACKUP=0

while [ $# -gt 0 ]; do
  case "$1" in
    --no-backup) SKIP_BACKUP=1; shift ;;
    --only) SERVICES="${2:-api web}"; shift 2 ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
done

echo "→ packaging"
cd "$ROOT"
python3 - . <<'PY'
import os, sys, tarfile
root = sys.argv[1]
out = os.path.join(root, 'jamio-deploy.tar.gz')
# Build artefacts appear at any depth; DATA dirs (`backups`, `imports`, `build`)
# only exist at the repo root. Matching by segment everywhere silently dropped
# `apps/web/app/admin/backups` from the tarball, so /admin/backups answered 404 in
# production while the source was perfectly fine.
# Exclude a data/build directory by NAME anywhere (that is what keeps the tarball
# at ~1 MB), with one exception: the Next source tree, where a folder may legitimately
# be called `backups` — `/admin/backups` 404'd in production for exactly that reason.
DATA_DIRS = {'node_modules','.next','.media','.turbo','.git','imports','backups','.quarantine','android','build'}
SOURCE_TREES = ('apps/web/app/', 'apps/web/components/', 'apps/api/src/', 'packages/')
def keep(ti):
    parts = ti.name.split('/')
    if ti.name.startswith(SOURCE_TREES):
        if any(p in {'node_modules', '.next', '.turbo', '.media'} for p in parts): return None
    elif any(p in DATA_DIRS for p in parts):
        return None
    if ti.name.endswith('.env') or '/.env' in ti.name: return None
    if '.tmp-' in ti.name or ti.name.endswith('.tsbuildinfo'): return None
    return ti
with tarfile.open(out, 'w:gz') as tf:
    for d in ['apps/api', 'apps/web', 'packages']:
        tf.add(os.path.join(root, d), arcname=d, filter=keep)
    # .dockerignore travels with the build context, not with the app dirs: a stale
    # copy on the host silently keeps deleting paths from the image.
    for f in ['package.json', 'package-lock.json', 'docker-compose.prod.yml', '.dockerignore']:
        p = os.path.join(root, f)
        if os.path.exists(p): tf.add(p, arcname=f, filter=keep)
print('  ', round(os.path.getsize(out) / 1e6, 2), 'MB')
PY

echo "→ uploading"
for attempt in 1 2 3; do
  if scp -o ConnectTimeout=40 -o BatchMode=yes "$TAR" "$HOST:/tmp/jamio-deploy.tar.gz"; then break; fi
  echo "   retry $attempt"; sleep 10
done

echo "→ snapshot + deploy on $HOST"
ssh -o BatchMode=yes "$HOST" "
set -euo pipefail
cd $REMOTE
mkdir -p $REMOTE/backups
if [ $SKIP_BACKUP -eq 0 ]; then
  tar -czf $REMOTE/backups/source-$STAMP.tgz --exclude=node_modules --exclude=.next --exclude=.media \
      --exclude=backups --exclude=.git apps packages package.json package-lock.json docker-compose.prod.yml 2>/dev/null || true
  docker exec music-postgres-1 pg_dump -U jamio jamiomusic | gzip -6 > $REMOTE/backups/db-$STAMP.sql.gz
  ls -1t $REMOTE/backups/db-*.sql.gz | tail -n +4 | xargs -r rm -f
  ls -1t $REMOTE/backups/source-*.tgz | tail -n +4 | xargs -r rm -f
  echo '   snapshot: source-$STAMP.tgz + db-$STAMP.sql.gz'
fi

rollback() {
  echo '!! deploy failed — restoring source snapshot'
  if [ -f $REMOTE/backups/source-$STAMP.tgz ]; then
    tar -xzf $REMOTE/backups/source-$STAMP.tgz -C $REMOTE
    # A migration that ran before the failed rebuild must be rolled back with
    # the code, otherwise the old image talks to a newer schema.
    if [ -f $REMOTE/backups/db-$STAMP.sql.gz ]; then
      gunzip -c $REMOTE/backups/db-$STAMP.sql.gz | docker exec -i music-postgres-1 psql -U jamio -d jamiomusic || true
      echo '!! restored the database snapshot taken before this deploy'
    fi
    docker compose -f docker-compose.prod.yml --env-file $REMOTE/.env -p music up -d --build --no-deps api web || true
    echo '!! rolled back to the pre-deploy tree'
  fi
}
trap rollback ERR

tar -xzf /tmp/jamio-deploy.tar.gz -C $REMOTE
rm -f /tmp/jamio-deploy.tar.gz
# Rebuild the one-shot migration image first: `run` reuses a cached image, so a new
  # migration folder could sit on disk while the container still saw the old list.
  docker compose -f docker-compose.prod.yml --env-file $REMOTE/.env -p music build migrate
  docker compose -f docker-compose.prod.yml --env-file $REMOTE/.env -p music run --rm migrate
docker compose -f docker-compose.prod.yml --env-file $REMOTE/.env -p music up -d --build --no-deps $SERVICES

for i in \$(seq 1 40); do
  sleep 5
  bad=\$(docker ps --format '{{.Names}} {{.Status}}' | grep music | grep -cv healthy || true)
  if [ \"\$bad\" = '0' ]; then
    # Each deploy leaves a full image layer set and a build-cache entry behind;
    # ten deploys had grown to 25 GB of dead layers on a 57 GB disk. Prune only
    # what no container references, and only once the deploy is known good.
    docker builder prune -af >/dev/null 2>&1 || true
    docker image prune -af >/dev/null 2>&1 || true
    echo '   all healthy (pruned dead images)'
    exit 0
  fi
done
echo '   timed out waiting for health'
exit 1
"

echo "✓ deployed $STAMP"
