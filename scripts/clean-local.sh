#!/usr/bin/env bash
# Tears down the local deployment and stops the port-forward. Leaves the
# minikube VM/cluster itself running (use `minikube delete` to remove it).
#
# Usage: ./scripts/clean-local.sh
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PF_PID_FILE="$REPO_ROOT/.port-forward.pid"

echo "==> Deleting demo app + Kong routes/plugins"
kubectl delete -f "$REPO_ROOT/manifests/kong/ingress.yaml" --ignore-not-found
kubectl delete -f "$REPO_ROOT/manifests/kong/plugins/consumer.yaml" --ignore-not-found
kubectl delete -f "$REPO_ROOT/manifests/kong/plugins/key-auth.yaml" --ignore-not-found
kubectl delete -f "$REPO_ROOT/manifests/kong/plugins/rate-limiting.yaml" --ignore-not-found
kubectl delete -f "$REPO_ROOT/manifests/demo-app/service.yaml" --ignore-not-found
kubectl delete -f "$REPO_ROOT/manifests/demo-app/deployment.yaml" --ignore-not-found

echo "==> Uninstalling Kong Helm release"
helm uninstall kong -n kong --ignore-not-found || true

echo "==> Deleting namespaces"
kubectl delete -f "$REPO_ROOT/manifests/00-namespace.yaml" --ignore-not-found

if [[ -f "$PF_PID_FILE" ]]; then
  echo "==> Stopping port-forward"
  kill "$(cat "$PF_PID_FILE")" 2>/dev/null || true
  rm -f "$PF_PID_FILE" "$REPO_ROOT/.port-forward.port" "$REPO_ROOT/.port-forward.log"
fi

echo "Done. Cluster itself is still running — 'minikube delete' to remove it entirely, or 'minikube stop' to pause it."
