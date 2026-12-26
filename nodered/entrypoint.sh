#!/bin/sh
set -eu

DEFAULT_FLOWS="/usr/src/node-red/default-flows.json"
DATA_DIR="${NODE_RED_DATA_DIR:-/data}"
TARGET_FLOWS="${DATA_DIR}/flows.json"

if [ ! -s "${TARGET_FLOWS}" ] && [ -f "${DEFAULT_FLOWS}" ]; then
    echo "[nodered] Seeding initial flows from ${DEFAULT_FLOWS} -> ${TARGET_FLOWS}"
    cp "${DEFAULT_FLOWS}" "${TARGET_FLOWS}"
else
    echo "[nodered] Using existing flows at ${TARGET_FLOWS}"
fi

exec /usr/src/node-red/entrypoint.sh "$@"
