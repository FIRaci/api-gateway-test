#!/usr/bin/env bash
# Deploys Kong Gateway (DB-less, config sourced from base.yaml + MongoDB via
# scripts/sync-kong-config.py, not the Kong Ingress Controller) + the demo
# app onto whatever cluster the current kubectl context points at.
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

echo "==> Installing Kong Gateway via Helm (DB-less mode, ingress controller disabled)"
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

echo "==> Publishing Kong config source files as ConfigMaps"
echo "    (kong-sync-mongo Secret with the Mongo URI must already exist — see"
echo "     manifests/kong-sync/cronjob.yaml for the kubectl create secret command)"
kubectl create configmap kong-sync-script -n kong \
  --from-file=sync-kong-config.py="$REPO_ROOT/scripts/sync-kong-config.py" \
  --dry-run=client -o yaml | kubectl apply -f -
kubectl create configmap kong-declarative-base -n kong \
  --from-file=base.yaml="$REPO_ROOT/manifests/kong-declarative/base.yaml" \
  --dry-run=client -o yaml | kubectl apply -f -

echo "==> Installing the recurring Kong config sync (base.yaml + MongoDB customers)"
kubectl apply -f "$REPO_ROOT/manifests/kong-sync/cronjob.yaml"

echo "==> Running one sync now so the gateway has config immediately"
kubectl create job --from=cronjob/kong-config-sync kong-config-sync-initial -n kong \
  --dry-run=client -o yaml | kubectl apply -f -
kubectl wait --for=condition=complete job/kong-config-sync-initial -n kong --timeout=60s || \
  kubectl logs job/kong-config-sync-initial -n kong

echo "==> Waiting for demo-app pods to be ready"
kubectl rollout status deployment/demo-app -n demo --timeout=120s

echo "==> Publishing the Grafana dashboard (customer/route traffic)"
if kubectl get namespace monitoring >/dev/null 2>&1; then
  kubectl create configmap kong-customer-route-dashboard -n monitoring \
    --from-file=kong-customer-dashboard.json="$REPO_ROOT/manifests/grafana/kong-customer-dashboard.json" \
    --dry-run=client -o yaml \
    | kubectl label -f - grafana_dashboard=1 --local -o yaml \
    | kubectl apply -f -
else
  echo "    no 'monitoring' namespace found (kube-prometheus-stack not installed here) — skipping."
  echo "    once Grafana is installed, apply manually with:"
  echo "      kubectl create configmap kong-customer-route-dashboard -n monitoring \\"
  echo "        --from-file=kong-customer-dashboard.json=manifests/grafana/kong-customer-dashboard.json \\"
  echo "        --dry-run=client -o yaml | kubectl label -f - grafana_dashboard=1 --local -o yaml | kubectl apply -f -"
fi

echo
echo "Done. Proxy IP: ${IP:-<pending, re-run: kubectl get svc kong-kong-proxy -n kong>}"
echo "Run ./scripts/test.sh to smoke-test routing, key-auth, and rate-limiting."
