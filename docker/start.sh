#!/bin/sh
set -eu
umask 077
case "${1:-}:${2:-}" in
  node:apps/xiaoling/src/main.ts|node:apps/friends/src/main.ts)
    shift
    exec node --import ./docker/forward.mjs "$@" ;;
  *) exec "$@" ;;
esac
