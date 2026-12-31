#!/usr/bin/env bash
# Run from the host as root. Only rebuildable caches; never prune volumes or images.
set -euo pipefail
export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
exec 9>/run/lock/kanzhe-deploy.lock
flock -n 9 || exit 0
df -h /
docker exec music-web-1 find /app/apps/web/.next/cache/fetch-cache -type f -mmin +1440 -delete || echo 'web cache unavailable' >&2
# Leave recent layers for incremental builds unless free space falls below 10 GiB.
if (( $(df --output=avail -k / | tail -1) < 10485760 )); then
  docker builder prune -af --filter until=24h --max-used-space 2GB
else
  docker builder prune -af --filter until=72h --max-used-space 4GB
fi
df -h /
