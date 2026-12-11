#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"

if [[ ! -x .venv/bin/python ]]; then
  python_bin="${RETRO_PYTHON:-}"
  if [[ -z "$python_bin" ]]; then
    for candidate in python3 python3.14 python3.13 python3.12 python3.11; do
      if command -v "$candidate" >/dev/null && "$candidate" -c 'import sys; sys.exit(sys.version_info < (3, 11))'; then
        python_bin="$candidate"
        break
      fi
    done
  fi
  if [[ -z "$python_bin" ]] || ! "$python_bin" -c 'import sys; sys.exit(sys.version_info < (3, 11))'; then
    echo "Python 3.11以上を用意し、RETRO_PYTHONにそのパスを指定してください。" >&2
    exit 1
  fi
  "$python_bin" -m venv .venv
fi
if [[ ! -f .venv/retro-requirements ]] || ! cmp -s requirements.txt .venv/retro-requirements; then
  .venv/bin/python -m pip install -r requirements.txt
  cp requirements.txt .venv/retro-requirements
fi
.venv/bin/python emulator/install.py

host="${RETRO_HOST:-0.0.0.0}"
port="${RETRO_PORT:-8766}"
scheme=http
set -- --host "$host" --port "$port" --workers 1 --no-proxy-headers
if [[ -n "${RETRO_CERT:-}" || -n "${RETRO_KEY:-}" ]]; then
  : "${RETRO_CERT:?証明書のパスを指定してください}"
  : "${RETRO_KEY:?秘密鍵のパスを指定してください}"
  set -- "$@" --ssl-certfile "$RETRO_CERT" --ssl-keyfile "$RETRO_KEY"
  scheme=https
fi
if [[ "$host" == "0.0.0.0" || "$host" == "127.0.0.1" ]]; then
  echo "RetroServer  ${scheme}://localhost:${port}"
fi
if [[ "$host" == "0.0.0.0" ]]; then
  /sbin/ifconfig | awk -v scheme="$scheme" -v port="$port" '
    $1=="inet" && ($2 ~ /^(10\.|192\.168\.|172\.(1[6-9]|2[0-9]|3[01])\.)/) {
      print "iPhone / PC  " scheme "://" $2 ":" port
    }'
elif [[ "$host" != "127.0.0.1" ]]; then
  echo "iPhone / PC  ${scheme}://${host}:${port}"
fi
export PYTHONDONTWRITEBYTECODE=1
exec .venv/bin/python -m uvicorn backend.app:app "$@"
