#!/bin/sh
set -eu
profile="$1"

mkdir /tmp/install-tl && cd /tmp/install-tl
wget -q "$TL_REPO/install-tl-unx.tar.gz"
tar xzf install-tl-unx.tar.gz --strip-components=1
./install-tl --profile "$profile" --repository "$TL_REPO"

# Arch-independent bin path (x86_64-linux on Intel, aarch64-linux on Apple Silicon)
ln -sfn "$(find /opt/texlive/bin -mindepth 1 -maxdepth 1 -type d | head -n1)" \
        /opt/texlive/current-bin

# Make sure latexmk is present whatever the collections pulled in
/opt/texlive/current-bin/tlmgr --repository "$TL_REPO" install latexmk || true

rm -rf /tmp/install-tl /tmp/tl.profile
