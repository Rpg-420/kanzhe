#!/usr/bin/env bash
# Exact states only: absent, stopped, starting and unhealthy are not ready.
set -euo pipefail
for container in "$@"; do
  state=$(docker inspect --format '{{.State.Running}} {{if .State.Health}}{{.State.Health.Status}}{{else}}missing{{end}}' "$container") || exit 1
  [ "$state" = 'true healthy' ] || { printf '%s not ready\n' "$container" >&2; exit 1; }
done
[ "$#" -gt 0 ]
