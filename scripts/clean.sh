#!/usr/bin/env bash
# Tears down everything deployed by scripts/deploy.sh.
#
# Usage: ./scripts/clean.sh
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

echo "==> Deleting demo app + Kong routes/plugins"
kubectl delete -f "$REPO_ROOT/manifests/kong/ingress.yaml" --ignore-not-found
kubectl delete -f "$REPO_ROOT/manifests/kong/plugins/consumer.yaml" --ignore-not-found
kubectl delete -f "$REPO_ROOT/manifests/kong/plugins/key-auth.yaml" --ignore-not-found
kubectl delete -f "$REPO_ROOT/manifests/kong/plugins/rate-limiting.yaml" --ignore-not-found
kubectl delete -f "$REPO_ROOT/manifests/demo-app/service.yaml" --ignore-not-found
kubectl delete -f "$REPO_ROOT/manifests/demo-app/deployment.yaml" --ignore-not-found

echo "==> Uninstalling Kong Helm release"
helm uninstall kong -n kong --ignore-not-found || true

echo "==> Deleting namespaces (this also removes the LoadBalancer Service and its GCP LB)"
kubectl delete -f "$REPO_ROOT/manifests/00-namespace.yaml" --ignore-not-found

echo "Done. Note: if you reserved a static IP for kong-proxy, it is NOT deleted automatically."
