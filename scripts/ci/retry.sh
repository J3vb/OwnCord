#!/usr/bin/env bash
#
# Run a network-only CI step up to N times, waiting longer between attempts.
#
#   bash scripts/ci/retry.sh <attempts> <command> [args...]
#   node --test scripts/ci/retry.test.mjs
#
# For downloads that fail on a runner or mirror hiccup (a module proxy stream
# reset, a dropped connection), so one blip does not cost a whole job re-run.
# Never wrap a test or build step: a retried test hides a flaky test.
#
# Waits RETRY_BASE_SECS (default 10) after the first failure and doubles it
# after each further one. Exits with the command's last status.

set -uo pipefail

if [[ $# -lt 2 || ! "$1" =~ ^[1-9][0-9]*$ ]]; then
  echo "usage: retry.sh <attempts> <command> [args...]" >&2
  exit 2
fi

attempts=$1
shift
wait_secs=${RETRY_BASE_SECS:-10}

for ((attempt = 1; ; attempt++)); do
  "$@"
  status=$?
  if ((status == 0)); then
    exit 0
  fi
  if ((attempt >= attempts)); then
    echo "retry.sh: '$*' failed $attempts time(s), giving up (exit $status)" >&2
    exit "$status"
  fi
  echo "retry.sh: '$*' failed (exit $status), attempt $attempt/$attempts; retrying in ${wait_secs}s" >&2
  sleep "$wait_secs"
  wait_secs=$((wait_secs * 2))
done
