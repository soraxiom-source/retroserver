#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"

if [[ $# -ne 1 || ! "$1" =~ ^100\.[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  echo "使い方: ./start-vpn.sh <iPhoneのTailscale IPv4>" >&2
  exit 2
fi
if command -v tailscale >/dev/null; then
  ip=$(tailscale ip -4)
else
  ip=$(TAILSCALE_BE_CLI=1 /Applications/Tailscale.app/Contents/MacOS/Tailscale ip -4)
fi
if [[ ! "$ip" =~ ^100\.[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  echo "MacのTailscale IPv4が見つかりません。" >&2
  exit 1
fi
export RETRO_HOST="$ip"
export RETRO_ALLOWED_HOSTS="$ip"
export RETRO_VPN_PEERS="$1,$ip"
exec ./start.sh
