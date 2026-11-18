#!/bin/sh
# Single-node start (Linux): every service on this machine. Settings: single-node.env (created on first run).
# usage: ./start.sh [settings file]
cd "$(dirname "$0")" || exit 1
command -v node >/dev/null 2>&1 || { echo "node not found: install Node.js 22.19 or later" >&2; exit 1; }
[ -d node_modules ] || { echo "node_modules missing: run npm ci first" >&2; exit 1; }
exec node tools/single-node.mjs "$@"
