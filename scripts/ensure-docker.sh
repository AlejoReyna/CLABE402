#!/bin/bash
# Bring the Docker daemon up. On the Mac CI runner, Docker Desktop can stay
# down after a crash ("Docker Desktop is unable to start") until the app is
# opened again. A cold start after the runner reaps the app can take longer
# than three minutes, so wait before killing a launch that is still in progress.
set -euo pipefail

ready() {
  docker info >/dev/null 2>&1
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

if ready; then
  exit 0
fi

if [ "$(uname -s)" != "Darwin" ]; then
  echo "Docker daemon is not running"
  docker info || true
  exit 1
fi

echo "Docker daemon is down; opening Docker Desktop"
open -a Docker || open -a "Docker Desktop" || true
if wait_ready 120; then
  exit 0
fi

echo "Docker still down after 4 minutes; quitting and opening it again"
osascript -e 'quit app "Docker"' >/dev/null 2>&1 || true
killall Docker "Docker Desktop" com.docker.backend >/dev/null 2>&1 || true
sleep 3
open -a Docker || open -a "Docker Desktop"

if wait_ready 150; then
  exit 0
fi

echo "Docker Desktop did not become ready"
docker info || true
exit 1
