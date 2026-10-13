#!/usr/bin/env bash
set -euo pipefail
: "${COMPOSE_DIR:?}" "${COMPOSE_FILE:?}" "${EXPORT_OVERRIDE:?}" "${SNAPSHOT_EPOCH:?}" "${EXPORT_SNAPSHOT_JSON:?}"
case "${CONTENT_SOURCE:-typecho}" in typecho|cms) ;; *) echo 'invalid CONTENT_SOURCE' >&2; exit 64;; esac
if [[ "${CONTENT_SOURCE:-typecho}" == cms ]]; then
  : "${CMS_READ_DB_HOST:?}" "${CMS_READ_DB_USER:?}" "${CMS_READ_DB_PASSWORD:?}" "${CMS_READ_DB_NAME:?}"
fi
docker compose -f "$COMPOSE_FILE" -f "$EXPORT_OVERRIDE" run --rm --no-TTY --no-deps \
  -e "CONTENT_SOURCE=${CONTENT_SOURCE:-typecho}" \
  -e CMS_EXPORT_PURPOSE=production \
  -e "SNAPSHOT_EPOCH=$SNAPSHOT_EPOCH" -e "EXPORT_SNAPSHOT_JSON=$EXPORT_SNAPSHOT_JSON" \
  -e "CMS_READ_DB_HOST=${CMS_READ_DB_HOST:-}" -e "CMS_READ_DB_PORT=${CMS_READ_DB_PORT:-3306}" \
  -e "CMS_READ_DB_USER=${CMS_READ_DB_USER:-}" -e "CMS_READ_DB_PASSWORD=${CMS_READ_DB_PASSWORD:-}" -e "CMS_READ_DB_NAME=${CMS_READ_DB_NAME:-}" \
  -e NODE_OPTIONS=--max-old-space-size=256 \
  -v "$COMPOSE_DIR/scripts:/app/scripts:ro" -v "$COMPOSE_DIR/cms/src/lib/db.js:/app/cms/src/lib/db.js:ro" \
  builder node /app/scripts/export-content-snapshot.js </dev/null
