#!/usr/bin/env bash
# Guarded working-tree deployment. Does not alter git history or restore into a live DB.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && (pwd -W 2>/dev/null || pwd))"
HOST="${DEPLOY_HOST:-root@193.151.152.85}"
REMOTE="${DEPLOY_DIR:-/music}"
STAMP="$(date +%Y%m%d-%H%M%S)"
SERVICES='api web'
while [ "$#" -gt 0 ]; do
  case "$1" in
    --only) [ "${2:-}" = api ] || [ "${2:-}" = web ] || exit 2; SERVICES="$2"; shift 2 ;;
    *) printf 'Unsupported argument: %s (backups are mandatory)\n' "$1" >&2; exit 2 ;;
  esac
done
[[ "$REMOTE" =~ ^/[A-Za-z0-9/_-]+$ ]] || exit 2
ARCHIVE="${TMPDIR:-$HOME/.cache}/kanzhe-deploy-$STAMP.tar.gz"
python3 "$ROOT/scripts/package-deploy.py" "$ARCHIVE"
UPLOAD="/root/kanzhe-deploy-$STAMP.tar.gz"
uploaded=0
for attempt in 1 2 3; do
  if scp -o BatchMode=yes -o StrictHostKeyChecking=yes "$ARCHIVE" "$ARCHIVE.sha256" "$HOST:/root/"; then uploaded=1; break; fi
  sleep 5
done
[ "$uploaded" = 1 ] || { echo 'Upload failed; deployment aborted' >&2; exit 1; }
ssh -o BatchMode=yes -o StrictHostKeyChecking=yes -o ConnectTimeout=20 -o ServerAliveInterval=15 -o ServerAliveCountMax=6 "$HOST" bash -s -- "$REMOTE" "$STAMP" "${SERVICES// /,}" "$UPLOAD" <<'REMOTE_SCRIPT'
set -euo pipefail
umask 077
exec 9>/run/lock/kanzhe-deploy.lock
flock -w 180 9 || { echo 'Another deployment or cache maintenance is active' >&2; exit 1; }
REMOTE=$1 STAMP=$2 SERVICES="${3//,/ }" UPLOAD=$4
# SSH joins its arguments and re-splits them on the remote shell. Services travel
# comma-separated so both names remain inside one positional argument.
cd /root
sha256sum -c "$UPLOAD.sha256"
cd "$REMOTE"
mkdir -p backups
# Database settings are read inside the container; never print credential values.
docker exec music-postgres-1 sh -c 'pg_dump -U "$POSTGRES_USER" "$POSTGRES_DB"' | gzip -6 > "backups/db-$STAMP.sql.gz"
gzip -t "backups/db-$STAMP.sql.gz"
tar -czf "backups/source-$STAMP.tgz" --exclude=node_modules --exclude=.next --exclude=.media --exclude=.git --exclude=target --exclude='apps/api/backups' --exclude='apps/api/imports' --exclude='apps/api/.cache' apps packages scripts package.json package-lock.json docker-compose.prod.yml .dockerignore
# Preserve immutable known-good image IDs before any build/tag replacement.
for service in api web; do
  image=$(docker inspect --format '{{.Image}}' "music-$service-1")
  docker image tag "$image" "kanzhe-known-good-$service:$STAMP"
done
# Keep a bounded rollback window: every deploy tags ~2.7GB of known-good images,
# and unbounded tags filled the server disk to ENOSPC. Retain the newest two
# stamps (four images) plus the currently running latest tags.
docker images --format '{{.Repository}}:{{.Tag}}' | grep '^kanzhe-known-good-' | sort -t: -k2 -r | tail -n +5 | xargs -r docker rmi >/dev/null 2>&1 || true
docker inspect --format '{{.Name}} {{.Image}} {{json .Mounts}}' music-api-1 music-web-1 music-postgres-1 > "backups/manifest-$STAMP.txt"
tar -tzf "backups/source-$STAMP.tgz" >/dev/null
# Build first: no migration, live source replacement or writer stop on build failure.
STAGE="$REMOTE/releases/$STAMP"
mkdir -p "$STAGE"
tar -xzf "$UPLOAD" -C "$STAGE"
cp "$REMOTE/.env" "$STAGE/.env"
cd "$STAGE"
docker compose -f docker-compose.prod.yml --env-file .env -p music build api web migrate
# Copy only code/build inputs; env, named volumes and media are untouched.
cd "$REMOTE"
tar -xzf "$UPLOAD" -C "$REMOTE"
# `docker compose run` inherits stdin. Because this script itself arrives on stdin
# over SSH, an interactive run can consume the remaining commands and silently
# exit 0 before rollout. Detach stdin explicitly and disable TTY allocation.
docker compose -f docker-compose.prod.yml --env-file .env -p music run --rm -T migrate < /dev/null
# Compose can consider a same-tag image up-to-date even after it was rebuilt.
# Force recreation so the verified newly-built images are actually serving.
# shellcheck disable=SC2086
docker compose -f docker-compose.prod.yml --env-file .env -p music up -d --force-recreate --no-build --no-deps $SERVICES < /dev/null
# Verify the running container IDs are the images we just built, not the
# previously healthy generation that happened to stay up.
for service in api web; do
  built=$(docker image inspect "music-$service:latest" --format '{{.Id}}')
  running=$(docker inspect "music-$service-1" --format '{{.Image}}')
  if [ -z "$built" ] || [ "$built" != "$running" ]; then
    echo "Image mismatch for $service: running=$running built=$built" >&2
    exit 1
  fi
done
for attempt in $(seq 1 40); do
  if bash scripts/container-health.sh music-api-1 music-web-1 && curl -fsS http://127.0.0.1:4001/api/v1/readyz >/dev/null && curl -fsS http://127.0.0.1:3100/ >/dev/null; then
    printf 'DEPLOY_VERIFIED stamp=%s\n' "$STAMP"
    # Source/DB snapshots and release staging dirs used to grow without bound.
    # Keep the newest three stamps (source + db + manifest) for rollback and
    # drop older staging copies; offsite copies live in S3/upload.am.
    # Nightly dumps share this folder, but have no matching manifest. Never
    # remove them as a side effect of rotating a deployment.
    for manifest in $(ls -1r backups/manifest-????????-??????.txt | tail -n +4); do
      old=${manifest#backups/manifest-}; old=${old%.txt}
      [[ $old =~ ^[0-9]{8}-[0-9]{6}$ ]] || continue
      rm -f -- "backups/source-$old.tgz" "$manifest"
    done
    # DB dumps age out separately under the host's daily backup policy.
    rm -f -- "$UPLOAD" "$UPLOAD.sha256"
    ls -1dt releases/* 2>/dev/null | tail -n +4 | xargs -r rm -rf || true
    exit 0
  fi
  sleep 5
done
echo "Health failed. Known-good images and predeploy source/DB retained under stamp $STAMP. No automatic database overwrite attempted; use guarded recovery." >&2
exit 1
REMOTE_SCRIPT
printf 'Deployment health verified: %s (public/browser smoke is still required)\n' "$STAMP"
