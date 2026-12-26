#!/usr/bin/env bash
set -euo pipefail

: "${DEVICE:=/dev/video0}"
: "${RESOLUTION:=1280x720}"
: "${FPS:=10}"
: "${PORT:=8080}"
: "${HOST:=0.0.0.0}"
: "${FORMAT:=MJPEG}"
: "${DROP_SAME_FRAMES:=30}"
: "${QUALITY:=80}"
: "${ALLOW_ORIGIN:=}"

fail() {
  echo "[camera] ERROR: $*" >&2
  exit 1
}

validate_int_range() {
  local name="$1"
  local value="$2"
  local min="$3"
  local max="$4"

  if [[ ! "${value}" =~ ^[0-9]+$ ]]; then
    fail "${name} must be an integer between ${min} and ${max} (got: ${value})"
  fi

  local num=$((10#${value}))
  if (( num < min || num > max )); then
    fail "${name} must be between ${min} and ${max} (got: ${value})"
  fi
}

if [[ "${DEVICE}" != /dev/video* || "${DEVICE}" == *".."* || ! "${DEVICE}" =~ ^/dev/video[a-zA-Z0-9._-]*$ ]]; then
  fail "DEVICE must start with /dev/video and contain only safe path characters (got: ${DEVICE})"
fi

if [[ ! "${RESOLUTION}" =~ ^[0-9]{3,4}x[0-9]{3,4}$ ]]; then
  fail "RESOLUTION must match WIDTHxHEIGHT with 3-4 digits per dimension (got: ${RESOLUTION})"
fi

validate_int_range "FPS" "${FPS}" 1 60
validate_int_range "PORT" "${PORT}" 1 65535
validate_int_range "QUALITY" "${QUALITY}" 1 100
validate_int_range "DROP_SAME_FRAMES" "${DROP_SAME_FRAMES}" 0 300

if [[ ! "${FORMAT}" =~ ^[A-Za-z0-9_-]{1,16}$ ]]; then
  fail "FORMAT must be an alphanumeric pixel format (got: ${FORMAT})"
fi

if [[ ! "${HOST}" =~ ^[a-zA-Z0-9.:_-]+$ || "${HOST}" == -* ]]; then
  fail "HOST must be a valid bind address (got: ${HOST})"
fi

args=(
  --device="${DEVICE}"
  --resolution="${RESOLUTION}"
  --desired-fps="${FPS}"
  --format="${FORMAT}"
  --host="${HOST}"
  --port="${PORT}"
  --drop-same-frames="${DROP_SAME_FRAMES}"
  --quality="${QUALITY}"
  --persistent
)

if [[ -n "${ALLOW_ORIGIN}" ]]; then
  if [[ "${ALLOW_ORIGIN}" == *$'\n'* || "${ALLOW_ORIGIN}" == *$'\r'* ]]; then
    fail "ALLOW_ORIGIN must not contain newline characters"
  fi
  args+=(--allow-origin="${ALLOW_ORIGIN}")
fi

echo "[camera] device=${DEVICE} res=${RESOLUTION} fps=${FPS} format=${FORMAT} host=${HOST} port=${PORT}"

exec ustreamer "${args[@]}"
