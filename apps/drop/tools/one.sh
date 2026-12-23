#!/usr/bin/env bash
# Runs one heavy command at a time on this machine: tools/one.sh cargo test -p uni-city
# Exits with the command's own code. Refuses to start below 900 MB of free memory.
set -u
root="$(cd "$(dirname "$0")/.." && pwd)"; lock="$root/.one.lock"
for _ in $(seq 1 280); do
  if mkdir "$lock" 2>/dev/null; then
    trap 'rmdir "$lock"' EXIT
    free=$(powershell -NoProfile -Command '[int]((Get-CimInstance Win32_OperatingSystem).FreePhysicalMemory/1KB)' | tr -d '\r')
    if [ "$free" -lt 900 ]; then echo "only $free MB free, not starting" >&2; exit 75; fi
    cd "$root" || exit 1
    CARGO_BUILD_JOBS=2 "$@"; exit $?
  fi
  sleep 2
done
echo "another heavy command held the lock for over 9 minutes: $lock" >&2; exit 75
