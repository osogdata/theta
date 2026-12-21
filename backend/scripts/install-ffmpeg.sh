#!/bin/sh
# Shared by the backend image and Linux CI. Pin a retained month-end build
# (daily snapshots expire). Refresh both release asset digests on upgrades.
set -eu
out=${1:?expected destination directory}
release=autobuild-2026-11-30-12-45
version=n9.1-7-gb19b76de55
case $(uname -m) in
  x86_64) platform=linux64; sha=1baa4ab43583a6c9882e7c7e61ed3bf16f8f09254c9a4265d616c30fe1fdf173 ;;
  aarch64) platform=linuxarm64; sha=4d1269102e02fc809d6564c8c914b955e8210c7cda4a0ae6abaa8601a6388c0f ;;
  *) echo 'Unsupported FFmpeg architecture' >&2; exit 1 ;;
esac
name=ffmpeg-$version-$platform-gpl-9.1
archive=${2:-${TMPDIR:-/tmp}}/$name.tar.xz
mkdir -p "$out" "$(dirname "$archive")"
if [ ! -f "$archive" ]; then
  curl -fsSL --retry 3 -o "$archive" \
    "https://github.com/FFmpeg-Builds/FFmpeg-Builds/releases/download/$release/$name.tar.xz"
fi
echo "$sha  $archive" | sha256sum -c -
tar -xJf "$archive" -C "$out" --strip-components=2 "$name/bin/ffmpeg" "$name/bin/ffprobe"
"$out/ffmpeg" -version
"$out/ffprobe" -version
