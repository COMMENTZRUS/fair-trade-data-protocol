#!/bin/sh
set -e
DATA_DIR="${FTDP_DATA_DIR:-/data}"
case "$DATA_DIR" in
  ""|"/"|"/app"|"/app/"*)
    echo "Refusing unsafe FTDP_DATA_DIR: $DATA_DIR" >&2
    exit 1
    ;;
esac
if [ "$(id -u)" = "0" ]; then
  mkdir -p "$DATA_DIR"
  NODE_UID="$(id -u node)"
  if [ "$(stat -c %u "$DATA_DIR" 2>/dev/null || echo "")" != "$NODE_UID" ]; then
    chown -hR node:node "$DATA_DIR"
  fi
  exec su-exec node:node "$@"
fi
exec "$@"
