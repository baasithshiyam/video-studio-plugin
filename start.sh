#!/bin/bash
# Opens Video Studio in Google Chrome.
#
#   ./start.sh         start it and open it
#   ./start.sh stop    stop it
#
# Your videos live in ~/VideoStudioWorkspace. To use another folder:
#   VIDEO_STUDIO_DEFAULT_WORKSPACE=/path/to/folder ./start.sh

cd "$(dirname "${BASH_SOURCE[0]}")" || exit 1

export VIDEO_STUDIO_BROWSER_PORT="${VIDEO_STUDIO_BROWSER_PORT:-47830}"
export VIDEO_STUDIO_MEDIA_PORT="${VIDEO_STUDIO_MEDIA_PORT:-47824}"
export VIDEO_STUDIO_HOST="${VIDEO_STUDIO_HOST:-claude}"
export VIDEO_STUDIO_DEFAULT_WORKSPACE="${VIDEO_STUDIO_DEFAULT_WORKSPACE:-$HOME/VideoStudioWorkspace}"
url="http://127.0.0.1:$VIDEO_STUDIO_BROWSER_PORT"

if [ "$(uname)" = Darwin ]; then
  data="$HOME/Library/Application Support/VideoStudio"
  log="$HOME/Library/Logs/VideoStudio.log"
else
  data="${XDG_CONFIG_HOME:-$HOME/.config}/VideoStudio"
  log="$data/browser.log"
fi
data="${VIDEO_STUDIO_DATA_DIR:-$data}"

running() { [ "$(curl -s -m 1 "$url/health")" = video-studio-browser ]; }

if [ "$1" = stop ]; then
  if running; then
    kill $(lsof -ti "tcp:$VIDEO_STUDIO_BROWSER_PORT" -sTCP:LISTEN) && echo "Video Studio has stopped."
  else
    echo "Video Studio is not running."
  fi
  exit
fi

# A Desktop icon starts with a short PATH, so look in the usual places for Node and ffmpeg.
export PATH="$PATH:/opt/homebrew/bin:/usr/local/bin"
node_ok() { [ "$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)" -ge 22 ]; }
if ! node_ok; then
  newest="$(ls -d "$HOME"/.nvm/versions/node/*/bin 2>/dev/null | sort -V | tail -1)"
  [ -n "$newest" ] && PATH="$newest:$PATH"
fi
if ! node_ok; then
  echo "Video Studio needs Node.js 22 or newer. Install it from https://nodejs.org, then run this again." >&2
  exit 1
fi
command -v ffmpeg >/dev/null || echo "ffmpeg was not found, so video details and editing will not work. Install it with: brew install ffmpeg" >&2

if [ ! -d node_modules/@modelcontextprotocol/sdk ]; then
  echo "Setting up for the first time. This takes a minute..."
  npm ci --omit=dev --ignore-scripts --no-audit --no-fund || exit 1
fi

if ! running; then
  mkdir -p "$data" "$(dirname "$log")"
  nohup node dist/server.mjs --browser "--data-dir=$data" >"$log" 2>&1 </dev/null &
  for _ in $(seq 1 75); do
    running && break
    sleep 0.2
  done
fi
if ! running; then
  echo "Video Studio could not start. Details are in $log" >&2
  exit 1
fi

echo "Video Studio is running at $url"
[ -n "$VIDEO_STUDIO_NO_OPEN" ] && exit 0
if [ "$(uname)" = Darwin ]; then
  open -a "Google Chrome" "$url/" 2>/dev/null || open "$url/"
else
  xdg-open "$url/" >/dev/null 2>&1 || echo "Open that address in your browser."
fi
