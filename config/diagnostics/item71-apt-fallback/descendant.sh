#!/bin/sh
# Remain in the monitored process group to exercise timeout descendant termination.
set -eu

dir=$1
delay=$2

mkdir -p "$dir"
printf '%s\n' "$$" > "$dir/child.pid"
cat "/proc/$$/stat" > "$dir/child.stat"
canary_at=$(( $(date +%s) + delay ))
printf '%s\n' "$canary_at" > "$dir/canary_at"

while :; do
  date +%s > "$dir/last-beat"
  printf '%s\n' "$(date +%s)" >> "$dir/heartbeat"
  now=$(date +%s)
  if [ "$now" -ge "$canary_at" ]; then
    printf 'canary %s\n' "$now" > "$dir/canary"
  fi
  sleep 1
done
