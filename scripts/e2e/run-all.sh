#!/usr/bin/env bash
# The whole click-through suite (sprint 6 T9) on a fresh local stack: the Hardhat chain, the
# locker (wrangler dev, local R2 and KV), the AI report stand-in (sample responses, no model
# calls) and the app on :5174 with the dev wallet. Everything it starts is stopped at the end.
#   npm run e2e          the suite
#   npm run e2e -- --up  only start the stack, for debugging
set -euo pipefail
set -m # each background job in its own process group, so it can be stopped with its children
cd "$(dirname "$0")/../.."
LOGS=$(mktemp -d "${TMPDIR:-/tmp}/quarters-e2e.XXXXXX")
PIDS=()
stop() {
  for pid in "${PIDS[@]}"; do kill -- "-$pid" 2>/dev/null || true; done
  wait 2>/dev/null || true
}
trap stop EXIT
wait_for() { # url, method
  for _ in $(seq 1 90); do
    if [ "$2" = rpc ]; then
      curl -sf -X POST -H 'content-type: application/json' --data '{"jsonrpc":"2.0","id":1,"method":"eth_chainId","params":[]}' "$1" >/dev/null && return 0
    else
      curl -sf -o /dev/null "$1" && return 0
    fi
    sleep 1
  done
  echo "timed out waiting for $1 (logs in $LOGS)" >&2
  exit 1
}
for port in 8545 8787 8899 5174; do
  if lsof -nP -iTCP:$port -sTCP:LISTEN >/dev/null 2>&1; then echo "port $port is in use; stop what runs there first" >&2; exit 1; fi
done

echo "chain…";  npm run node >"$LOGS/chain.log" 2>&1 & PIDS+=($!); wait_for http://127.0.0.1:8545 rpc
npm run deploy:local >"$LOGS/deploy.log" 2>&1 && npm run export:abi >>"$LOGS/deploy.log" 2>&1
(cd locker && node scripts/dev-vars.mjs) >"$LOGS/locker.log"
echo "locker…"; (cd locker && exec npx wrangler dev --port 8787 --ip 127.0.0.1 --persist-to "$LOGS/locker-store") >>"$LOGS/locker.log" 2>&1 & PIDS+=($!)
echo "report…"; npm run report:dev >"$LOGS/report.log" 2>&1 & PIDS+=($!)
echo "app…";    (cd app && VITE_NETWORK=local exec npx vite --port 5174 --strictPort --bypass-lock) >"$LOGS/app.log" 2>&1 & PIDS+=($!)
wait_for http://127.0.0.1:8787/health http
wait_for http://localhost:5174/app/ http

if [ "${1:-}" = "--up" ]; then # leave the stack running for debugging; Ctrl-C (or stopping this script) stops it
  echo "stack up: app http://localhost:5174, locker :8787, report :8899, chain :8545 (logs in $LOGS)"
  while true; do sleep 3600 & wait $!; done # wait, so a stop signal runs the clean-up at once
fi

status=0
npm run e2e:tenant || status=1
npm run e2e:landlord || status=1
echo "logs and screenshots: $LOGS, .e2e/"
exit $status
