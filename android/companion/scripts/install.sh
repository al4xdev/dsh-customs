#!/usr/bin/env bash
set -euo pipefail

script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
android_dir="$(cd -- "$script_dir/.." && pwd)"
apk="$android_dir/app/build/outputs/apk/debug/app-debug.apk"
app_id="com.al4xdev.dshcompanion"
adb_user="${COMPANION_ADB_USER:-0}"

mode="install"
skip_build=0
for arg in "$@"; do
  case "$arg" in
    --update-token) mode="update-token" ;;
    --no-build) skip_build=1 ;;
    -h|--help)
      echo "Usage: $0 [--no-build | --update-token]"
      echo "  (default)       Build the APK, install via ADB (user $adb_user), and renew the 365-day cookie."
      echo "  --no-build      Install the already-built APK and renew the cookie."
      echo "  --update-token  Send the current dsh-companion token to the installed app to renew the 365-day cookie."
      exit 0
      ;;
    *) echo "Unknown option: $arg" >&2; exit 2 ;;
  esac
done

require_adb_device() {
  local count
  count=$(adb devices | awk 'NR>1 && $2=="device" {c++} END {print c+0}')
  if [ "$count" -lt 1 ]; then
    echo "No authorized Android device found over ADB. Connect USB and accept debugging." >&2
    exit 1
  fi
}

read_live_token() {
  local token
  token=$(journalctl --user -u dsh-companion -n 30 --no-pager \
    | grep -oE 'token=[^[:space:]]+' | tail -n 1 | sed 's/^token=//')
  if [ -z "$token" ]; then
    echo "No active token found in dsh-companion journal. Check: systemctl --user status dsh-companion" >&2
    exit 1
  fi
  printf '%s' "$token"
}

push_token_to_app() {
  local token
  token="$(read_live_token)"
  adb shell am start --user "$adb_user" -n "$app_id/.MainActivity" --es token "$token" >/dev/null
  echo "Token sent to $app_id (user $adb_user). WebView exchanged it for a 365-day cookie."
}

require_adb_device

if [ "$mode" = "update-token" ]; then
  push_token_to_app
  exit 0
fi

if [ "$skip_build" -eq 0 ] || [ ! -f "$apk" ]; then
  "$script_dir/build.sh"
fi

adb install --user "$adb_user" -r "$apk"
push_token_to_app
