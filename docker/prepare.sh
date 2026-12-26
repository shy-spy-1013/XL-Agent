#!/bin/sh
set -eu
for dir in /data/xiaoling /data/friends; do
  if [ "$(stat -c %u "$dir")" = 0 ]; then
    chmod 700 "$dir"
    chown xiaoling:xiaoling "$dir"
  fi
done
