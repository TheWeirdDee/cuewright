#!/usr/bin/env bash
# Starts the processes for one Railway service. Exits when any of them exits, so the platform restarts it.
set -euo pipefail
cd /app
# Pass a stop request on to every process, so a restart lets them finish the step they are on.
trap 'kill -TERM $(jobs -p) 2>/dev/null || true; wait; exit 0' TERM INT
export APP_ENV=hosted WORKERS_DIR=/app/workers PYTHON_BIN=python
case "${SERVICE:?SERVICE is required}" in
  core)
    export API_PORT="${PORT:-8787}" STORAGE_DIR="${STORAGE_DIR:-/data/storage}" SAMPLES_DIR="${SAMPLES_DIR:-/app/deploy/seed/samples}"
    mkdir -p "$STORAGE_DIR"
    # First boot on an empty volume: restore the media and artifacts of runs already published.
    if [ -d deploy/seed/storage ] && [ -z "$(ls -A "$STORAGE_DIR")" ]; then cp -a deploy/seed/storage/. "$STORAGE_DIR/"; fi
    (cd scripts && node --import tsx db/migrate.ts)
    (cd apps/api && exec node --import tsx src/main.ts) &
    sleep 4
    (cd apps/orchestrator && exec node --import tsx src/main.ts) &
    (cd apps/indexer && exec node --import tsx src/main.ts) &
    (cd workers && CUEWRIGHT_API_URL="http://127.0.0.1:${API_PORT}" exec python -m cuewright_workers.verifier) &
    ;;
  worker)
    (cd workers && exec python -m cuewright_workers.provider) &
    ;;
  *) echo "unknown SERVICE=$SERVICE"; exit 2 ;;
esac
wait -n
echo "a process exited; stopping so the service restarts"
exit 1
