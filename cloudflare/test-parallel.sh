#!/usr/bin/env bash
# Run all suites in four independent local workerd processes. Each group has a
# fresh fixture and its own Durable Object and R2 storage. Keep 01 and 03 together
# because 03 searches for the post made by 01. Run 08 after moderation so
# it can check the forum log contains admin actions.
set -euo pipefail
cd "$(dirname "$0")"
root=$(mktemp -d "${TMPDIR:-/tmp}/leadbbs-workers.XXXXXXXX")
echo "Worker test logs and local state: $root"
groups=('01 02 03 04 05 06 08' '07 09 10 11 12 13 14' '15 16 17 18 19' '20 21 22 23 24 25')
workers=()
runners=()
stop_workers() {
  for pid in "${workers[@]}"; do kill "$pid" 2>/dev/null || true; done
  for pid in "${workers[@]}"; do wait "$pid" 2>/dev/null || true; done
}
trap stop_workers EXIT
trap 'exit 130' INT TERM
for i in "${!groups[@]}"; do
  port=$((8801 + i))
  PORT=$port LEADBBS_STATE="$root/$port" node dev.mjs >"$root/$port.log" 2>&1 &
  workers+=("$!")
done
for i in "${!groups[@]}"; do
  port=$((8801 + i))
  url="http://127.0.0.1:$port"
  for attempt in {1..60}; do
    if ! kill -0 "${workers[i]}" 2>/dev/null; then break; fi
    if grep -Fq "$url/" "$root/$port.log"; then break; fi
    sleep 1
  done
  if ! kill -0 "${workers[i]}" 2>/dev/null || ! grep -Fq "$url/" "$root/$port.log"; then
    echo "Failed to start Worker on $port" >&2
    tail -20 "$root/$port.log" >&2
    exit 1
  fi
done
for i in "${!groups[@]}"; do
  port=$((8801 + i))
  read -ra ids <<<"${groups[i]}"
  echo "Running ${groups[i]} on port $port"
  bash test.sh "http://127.0.0.1:$port" "${ids[@]}" >"$root/$port.tests" 2>&1 &
  runners+=("$!")
done
rc=0
for pid in "${runners[@]}"; do
  wait "$pid" || rc=1
done
grep -hE '^=== |^FAIL |^Passed |^Incomplete suite|^Missing local' "$root"/*.tests || true
# A failed background request or form can leave the expected DB row unchanged.
# Surface those failures even when the browser checks all pass.
if grep -hE '^(ASP |ADO |Virtual filesystem error|5[0-9][0-9] /)' "$root"/*.log; then
  echo 'Worker errors detected. Check the server logs.' >&2
  rc=1
fi
awk '/^=== / {split($(NF-2), counts, "/"); passed+=counts[1]; total+=counts[2]; suites++}
     END {printf "Total: %d/%d checks in %d completed suites.\n", passed, total, suites}' "$root"/*.tests
exit "$rc"
