#!/usr/bin/env bash
set -euo pipefail

script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
android_dir="$(cd -- "$script_dir/.." && pwd)"
lab_root="${COMPANION_ANDROID_LAB_ROOT:-/home/alex/git/my/ha_app/.ci-cd/android/.local}"
sdk_root="$lab_root/sdk"
gradle_cache="$lab_root/gradle-cache"
android_home="$lab_root/android-home"
builder_image="${COMPANION_ANDROID_IMAGE:-casa-de-tequila-android-builder:agp-9.2.1}"

docker run --rm --user root \
    -v "$android_dir:/workspace" \
    -v "$sdk_root:/opt/android-sdk" \
    -v "$gradle_cache:/home/gradle/.gradle" \
    -v "$android_home:/root/.android" \
    -e ANDROID_SDK_ROOT=/opt/android-sdk \
    -e GRADLE_USER_HOME=/home/gradle/.gradle \
    -e COMPANION_VERSION_NAME="${COMPANION_VERSION_NAME:-2.0.0}" \
    -e COMPANION_VERSION_CODE="${COMPANION_VERSION_CODE:-1}" \
    -e COMPANION_BASE_URL="${COMPANION_BASE_URL:-https://dsh.tail37b3d7.ts.net:8443/}" \
    -w /workspace \
    "$builder_image" bash -lc '
        set -euo pipefail
        gradle assembleDebug --no-daemon
        chown -R 1000:1000 /workspace/app/build /workspace/.gradle /workspace/.kotlin /root/.android 2>/dev/null || true
    '

apk="$android_dir/app/build/outputs/apk/debug/app-debug.apk"
sha256sum "$apk"
printf 'APK: %s\n' "$apk"
