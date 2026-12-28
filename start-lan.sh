#!/usr/bin/env bash
set -e
cd "$(dirname "$0")"
PORT="${PORT:-3005}" node server.js
