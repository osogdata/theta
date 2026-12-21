#!/bin/sh
# Bookworm only. Trust Jellyfin's key for this repository, not Debian's.
set -eu
export DEBIAN_FRONTEND=noninteractive
apt-get update -o APT::Update::Error-Mode=any
apt-get install -y --no-install-recommends ca-certificates curl

# Jellyfin Team: 4918 AABC 486C A052 358D 778D 4902 3CD0 1DE2 1A7B
key=/etc/apt/keyrings/jellyfin.asc
curl -fsSL --retry 3 https://repo.jellyfin.org/jellyfin_team.gpg.key -o "$key"
echo "a0cde241ae297fa6f0265c0bf15ce9eb9ee97c008904a59ab367a67d59532839  $key" | sha256sum -c -
echo "deb [signed-by=$key] https://repo.jellyfin.org/debian bookworm main" > /etc/apt/sources.list.d/jellyfin.list
cat > /etc/apt/preferences.d/jellyfin <<'EOF'
Package: jellyfin-ffmpeg8
Pin: origin repo.jellyfin.org
Pin-Priority: 500

Package: *
Pin: origin repo.jellyfin.org
Pin-Priority: -1
EOF

apt-get update -o APT::Update::Error-Mode=any
apt-get install -y --no-install-recommends jellyfin-ffmpeg8
dpkg --compare-versions "$(dpkg-query -W -f='${Version}' jellyfin-ffmpeg8)" ge 8.1.3-2-bookworm
ffmpeg -version
ffprobe -version
apt-get purge -y --auto-remove curl
rm -rf /var/lib/apt/lists/*
