#!/bin/sh
set -eu

DATA="${PROJECT_DIR:-/data}"
mkdir -p "$DATA"

if [ "$(id -u)" = "0" ]; then
    # Only touch ownership when the top folder isn't ours already
    # (new bind mounts are usually root-owned).
    if [ "$(stat -c %u "$DATA")" != "1000" ]; then
        echo "fixing ownership of $DATA"
        chown -R 1000:1000 "$DATA"
    fi
    export HOME=/home/tex
    exec setpriv --reuid=1000 --regid=1000 --clear-groups "$@"
fi

exec "$@"
