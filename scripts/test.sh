#!/usr/bin/env bash
# Smoke-tests the deployed gateway: routing, key-auth enforcement, and
# rate-limiting. Exits non-zero if any assertion fails.
#
# Target resolution, in order:
#   1. $PROXY_URL if set (e.g. PROXY_URL=http://127.0.0.1:8000 ./scripts/test.sh)
#   2. kong-kong-proxy's LoadBalancer IP, if it has one (GKE, or minikube tunnel)
#   3. localhost + the port from a running scripts/deploy-local.sh port-forward
#
# Usage: ./scripts/test.sh
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
API_KEY="demo-key-changeme"

if [[ -n "${PROXY_URL:-}" ]]; then
  BASE_URL="$PROXY_URL"
else
  # Prefer a locally-running port-forward (scripts/deploy-local.sh) over the
  # Service's LoadBalancer IP: on minikube, `status.loadBalancer.ingress`
  # only clears when a tunnel/cloud-provider actively manages it, so it can
  # go stale (still 127.0.0.1) after `minikube tunnel` is stopped even though
  # nothing is listening there anymore.
  PF_PID_FILE="$REPO_ROOT/.port-forward.pid"
  IP=$(kubectl get svc kong-kong-proxy -n kong -o jsonpath='{.status.loadBalancer.ingress[0].ip}' 2>/dev/null || true)
  if [[ -f "$PF_PID_FILE" ]] && kill -0 "$(cat "$PF_PID_FILE")" 2>/dev/null; then
    PORT=$(cat "$REPO_ROOT/.port-forward.port" 2>/dev/null || echo 8000)
    BASE_URL="http://127.0.0.1:$PORT"
  elif [[ -n "$IP" ]]; then
    BASE_URL="http://$IP"
  else
    echo "Couldn't find a target: kong-kong-proxy has no external IP and no local port-forward is running." >&2
    echo "Run ./scripts/deploy.sh (GKE) or ./scripts/deploy-local.sh (minikube) first." >&2
    exit 1
  fi
fi
echo "Target: $BASE_URL"

fail=0

check() {
  local desc="$1" expected="$2" actual="$3"
  if [[ "$actual" == "$expected" ]]; then
    echo "  OK   $desc (got $actual)"
  else
    echo "  FAIL $desc (expected $expected, got $actual)"
    fail=1
  fi
}

echo "==> Request without API key -> expect 401 (key-auth enforcing)"
code=$(curl -s -o /dev/null -w '%{http_code}' "$BASE_URL/httpbin/get")
check "unauthenticated request" "401" "$code"

echo "==> Request with API key -> expect 200"
code=$(curl -s -o /dev/null -w '%{http_code}' "$BASE_URL/httpbin/get" -H "apikey: $API_KEY")
check "authenticated request" "200" "$code"

echo "==> Bursting past the rate limit (5/min) -> expect at least one 429"
saw_429=0
for i in $(seq 1 8); do
  code=$(curl -s -o /dev/null -w '%{http_code}' "$BASE_URL/httpbin/get" -H "apikey: $API_KEY")
  echo "  request $i -> $code"
  [[ "$code" == "429" ]] && saw_429=1
done
if [[ "$saw_429" == "1" ]]; then
  echo "  OK   rate limit triggered"
else
  echo "  FAIL rate limit never triggered"
  fail=1
fi

if [[ "$fail" == "0" ]]; then
  echo
  echo "All checks passed."
else
  echo
  echo "Some checks failed." >&2
  exit 1
fi
