#!/bin/bash
# Wait until the Docker daemon answers. On the Mac CI runner, never quit or
# kill Docker Desktop: a slow start and a manual image build share this Mac,
# and killall closes both. The runner also reaps processes that a job starts,
# so a LaunchAgent (not the job) is what opens Docker again after the job ends.
set -euo pipefail

ready() {
  docker info >/dev/null 2>&1
}

# Docker Desktop or its engine is already on this Mac. Do not start a second copy.
alive() {
  pgrep -x Docker >/dev/null 2>&1 && return 0
  pgrep -x "Docker Desktop" >/dev/null 2>&1 && return 0
  pgrep -x com.docker.backend >/dev/null 2>&1 && return 0
  return 1
}

# $1 = attempts, 2 seconds apart. Prints a line every 30 seconds.
wait_ready() {
  local tries=$1
  local i
  for i in $(seq 1 "$tries"); do
    if ready; then
      echo "Docker is ready"
      return 0
    fi
    if [ $((i % 15)) -eq 0 ]; then
      echo "still waiting for Docker ($((i * 2))s)"
    fi
    sleep 2
  done
  return 1
}

# Opens Docker only when nothing is running. launchd owns the open, so the
# runner's end-of-job orphan cleanup does not keep the app closed.
open_via_agent() {
  local uid plist
  uid="$(id -u)"
  plist="${HOME}/Library/LaunchAgents/com.clabe402.docker-desktop.plist"
  mkdir -p "${HOME}/Library/LaunchAgents"
  cat > "$plist" <<'EOF'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>com.clabe402.docker-desktop</string>
  <key>ProgramArguments</key>
  <array>
    <string>/bin/bash</string>
    <string>-c</string>
    <string>if pgrep -x Docker >/dev/null 2>&amp;1 || pgrep -x com.docker.backend >/dev/null 2>&amp;1; then exit 0; fi; open -a Docker -g || open -a "Docker Desktop" -g</string>
  </array>
  <key>RunAtLoad</key>
  <true/>
  <key>StartInterval</key>
  <integer>60</integer>
</dict>
</plist>
EOF
  launchctl bootstrap "gui/${uid}" "$plist" 2>/dev/null || true
  launchctl kickstart "gui/${uid}/com.clabe402.docker-desktop" 2>/dev/null || true
  if ! alive; then
    open -a Docker -g || open -a "Docker Desktop" -g || true
  fi
}

if [ "$(uname -s)" = "Darwin" ]; then
  # Loaded even when the daemon is already up, so the runner's end-of-job
  # cleanup does not leave Docker closed until the next job.
  open_via_agent
fi

if ready; then
  exit 0
fi

if [ "$(uname -s)" != "Darwin" ]; then
  echo "Docker daemon is not running"
  docker info || true
  exit 1
fi

if alive; then
  echo "Docker processes are already running; waiting for the daemon (not restarting)"
else
  echo "Docker is not running; waiting for Docker Desktop to open"
fi

# Eight minutes. A cold start after the runner reaps the app can exceed five.
if wait_ready 240; then
  exit 0
fi

echo "Docker Desktop did not become ready"
docker info || true
exit 1
