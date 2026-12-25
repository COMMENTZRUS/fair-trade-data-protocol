#!/bin/sh
set -e
DATA_DIR="${FTDP_DATA_DIR:-/data}"
if [ "$(id -u)" = "0" ]; then
  mkdir -p "$DATA_DIR"
  chown -hR node:node "$DATA_DIR"
  exec su-exec node:node "$@"
fi
exec "$@"
