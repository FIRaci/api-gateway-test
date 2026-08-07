#!/usr/bin/env bash
# Deploys Kong Gateway (DB-less, Kong Ingress Controller) + the demo app onto
# whatever cluster the current kubectl context points at.
#
# Usage: ./scripts/deploy.sh
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

echo "==> Checking kubectl context"
kubectl config current-context
read -r -p "Deploy Kong onto this cluster? [y/N] " confirm
if [[ ! "$confirm" =~ ^[Yy]$ ]]; then
  echo "Aborted."
  exit 1
fi

echo "==> Creating namespaces"
kubectl apply -f "$REPO_ROOT/manifests/00-namespace.yaml"

echo "==> Adding/updating the Kong Helm repo"
helm repo add kong https://charts.konghq.com >/dev/null 2>&1 || true
helm repo update kong >/dev/null

echo "==> Installing Kong Gateway + Ingress Controller via Helm (DB-less mode)"
echo "    (the chart manages its own CRDs — KongPlugin, KongConsumer, KongIngress, ...)"
helm upgrade --install kong kong/kong \
  --namespace kong \
  --create-namespace \
  -f "$REPO_ROOT/helm/values.yaml" \
  --wait --timeout 5m

echo "==> Waiting for kong-kong-proxy to get an external IP (this can take a minute on GKE)"
for i in $(seq 1 60); do
  IP=$(kubectl get svc kong-kong-proxy -n kong -o jsonpath='{.status.loadBalancer.ingress[0].ip}' 2>/dev/null || true)
  if [[ -n "$IP" ]]; then
    echo "    external IP: $IP"
    break
  fi
  sleep 5
done
if [[ -z "${IP:-}" ]]; then
  echo "    still pending after 5m — check 'kubectl get svc kong-kong-proxy -n kong' later."
fi

echo "==> Deploying demo app"
kubectl apply -f "$REPO_ROOT/manifests/demo-app/deployment.yaml"
kubectl apply -f "$REPO_ROOT/manifests/demo-app/service.yaml"

echo "==> Applying Kong plugins, consumer, and route"
kubectl apply -f "$REPO_ROOT/manifests/kong/plugins/rate-limiting.yaml"
kubectl apply -f "$REPO_ROOT/manifests/kong/plugins/key-auth.yaml"
kubectl apply -f "$REPO_ROOT/manifests/kong/plugins/consumer.yaml"
kubectl apply -f "$REPO_ROOT/manifests/kong/ingress.yaml"

echo "==> Waiting for demo-app pods to be ready"
kubectl rollout status deployment/demo-app -n demo --timeout=120s

echo
echo "Done. Proxy IP: ${IP:-<pending, re-run: kubectl get svc kong-kong-proxy -n kong>}"
echo "Run ./scripts/test.sh to smoke-test routing, key-auth, and rate-limiting."
