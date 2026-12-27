#!/bin/bash
cd "$(dirname "$0")" || {
  echo "Could not open the Christmas Family Cup folder."
  read -r -p "Press Return to close."
  exit 1
}

echo "Christmas Family Cup"
echo "Folder: $(pwd)"
echo

if ! command -v node >/dev/null 2>&1; then
  echo "Node.js is required to run Christmas Family Cup."
  echo "Install the LTS version from https://nodejs.org and then double-click this file again."
  read -r -p "Press Return to close."
  exit 1
fi

if ! command -v npm >/dev/null 2>&1; then
  echo "npm was not found. Reinstall Node.js LTS from https://nodejs.org and try again."
  read -r -p "Press Return to close."
  exit 1
fi

if [ ! -f scripts/wait-ready.js ]; then
  echo "The startup checker is missing. Please download the full Christmas Family Cup package again."
  read -r -p "Press Return to close."
  exit 1
fi

if [ ! -f node_modules/express/package.json ] || [ ! -f node_modules/cloudflared/package.json ]; then
  echo "Installing Christmas Family Cup. This happens only the first time."
  if ! npm install --omit=dev; then
    echo "Install failed. Check the internet connection and try again."
    read -r -p "Press Return to close."
    exit 1
  fi
fi

if [ ! -f node_modules/express/package.json ] || [ ! -f node_modules/ws/package.json ] || [ ! -f node_modules/cloudflared/package.json ]; then
  echo "Install did not finish, so the game cannot start."
  read -r -p "Press Return to close."
  exit 1
fi

if [ ! -f dist/index.html ] || [ ! -f server/index.js ]; then
  echo "The game files are missing. Please download the full Christmas Family Cup package again."
  read -r -p "Press Return to close."
  exit 1
fi

PORT="$(node scripts/wait-ready.js --once || true)"
SERVER_PID=""
if [ -z "$PORT" ]; then
  echo "Starting Christmas Family Cup..."
  node server/index.js > christmas-family-cup.log 2>&1 &
  SERVER_PID=$!
  echo "Waiting for the game server to answer..."
  PORT="$(node scripts/wait-ready.js || true)"
fi

if [ -z "$PORT" ]; then
  echo "The game server did not start. Close any old Christmas Family Cup windows and try again."
  if [ -f christmas-family-cup.log ]; then
    echo
    echo "Server log:"
    cat christmas-family-cup.log
  fi
  read -r -p "Press Return to close."
  exit 1
fi

echo "Server is ready."
echo "Opening http://127.0.0.1:${PORT}"
open "http://127.0.0.1:${PORT}"
echo "Leave this window open while the family plays."
if [ -n "$SERVER_PID" ]; then
  wait "$SERVER_PID"
else
  read -r -p "The game is already running. Press Return to close this window."
fi
