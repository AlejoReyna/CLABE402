#!/bin/bash
# Bring the Docker daemon up. On the Mac CI runner, Docker Desktop can stay
# down after a crash ("Docker Desktop is unable to start") until the app is
# quit and opened again.
set -euo pipefail

ready() {
  docker info >/dev/null 2>&1
}

if ready; then
  exit 0
fi

if [ "$(uname -s)" != "Darwin" ]; then
  echo "Docker daemon is not running"
  docker info || true
  exit 1
fi

echo "Docker daemon is down; restarting Docker Desktop"
osascript -e 'quit app "Docker"' >/dev/null 2>&1 || true
# A stuck quit can leave the backend wedged. Drop the user processes, then relaunch.
killall Docker "Docker Desktop" com.docker.backend >/dev/null 2>&1 || true
sleep 3
open -a Docker || open -a "Docker Desktop"

for _ in $(seq 1 90); do
  if ready; then
    echo "Docker is ready"
    exit 0
  fi
  sleep 2
done

echo "Docker Desktop did not become ready"
docker info || true
exit 1
