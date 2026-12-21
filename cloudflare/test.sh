#!/usr/bin/env bash
# Run the original Playwright suites against an already running LOCAL TEST fixture.
# The tests write posts, remove users, and change site settings. Never use live data.
# Usage: bash cloudflare/test.sh [http://127.0.0.1:8787] [01 02 ...]
set -euo pipefail
cd "$(dirname "$0")"
if [[ ${1-} == --parallel ]]; then exec bash test-parallel.sh; fi
if [[ ${1-} == http* ]]; then LEADBBS_URL=$1; shift; fi
export LEADBBS_URL=${LEADBBS_URL:-http://127.0.0.1:8787}
export LEADBBS_TEST_SQLITE=${LEADBBS_TEST_SQLITE:-1}
if [[ ! $LEADBBS_URL =~ ^http://(127\.0\.0\.1|localhost):[0-9]+$ ]]; then
  echo "Use a local test server URL such as http://127.0.0.1:8787" >&2
  exit 2
fi

# Keep Playwright and test logs out of the served checkout. The original run-all.sh
# unconditionally restarts AxonASP by process name, which could kill another server.
run=$(mktemp -d "${TMPDIR:-/tmp}/leadbbs-browser.XXXXXXXX")
echo "Target $LEADBBS_URL. Test logs: $run"
# 10-mobile-misc locates its actual upload fixture relative to import.meta.url.
mkdir -p "$run/test/browser"
cp ../test/browser/*.mjs "$run/test/browser/"
ln -s "$PWD/../images" "$run/images"
ln -s "$PWD/node_modules" "$run/node_modules"
export LEADBBS_CHROMIUM=${LEADBBS_CHROMIUM:-$(command -v chromium || true)}
cd "$run/test/browser"
suites=()
if (( $# )); then
  for id in "$@"; do
    if [[ ! $id =~ ^[0-9]{2}$ ]] || ! compgen -G "$id-*.mjs" >/dev/null; then
      echo "Unknown suite ID: $id (use two digits)" >&2
      exit 2
    fi
    suites+=("$id"-*.mjs)
  done
else
  suites=([0-9][0-9]-*.mjs)
fi

# Verify the loopback-only ASP test oracle and the board fixture before any writes.
url="$LEADBBS_URL/test/browser/helpers/q.asp"
if ! curl --max-time 30 -fsSG "$url" --data-urlencode 'sql=SELECT BoardID FROM leadbbs_boards WHERE BoardID=100' \
  | grep -Eq '^100[[:space:]]+$'; then
  echo 'Missing local test helpers, board 100, or database connection.' >&2
  exit 1
fi

failed=()
passed=0
total=0
for suite in "${suites[@]}"; do
  echo "============== $suite"
  log="$run/${suite%.mjs}.log"
  rc=0
  node "$suite" 2>&1 | tee "$log" || rc=$?
  # Suites 23–25 print a summary even when a check fails, but exit 0.
  summary=$(grep '^=== ' "$log" | tail -1 || true)
  if [[ $summary =~ :\ ([0-9]+)/([0-9]+)\ passed\ ===$ ]]; then
    good=${BASH_REMATCH[1]}
    count=${BASH_REMATCH[2]}
    passed=$((passed + good))
    total=$((total + count))
    if (( rc == 0 && good == count && count > 0 )); then continue; fi
  else
    echo "Incomplete suite (exit $rc)"
  fi
  failed+=("$suite")
done
echo "Passed $passed/$total checks in completed suites. Failed or incomplete suites: ${#failed[@]}/${#suites[@]}."
if (( ${#failed[@]} )); then
  echo "Failures: ${failed[*]}"
  exit 1
fi
