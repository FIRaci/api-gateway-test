#!/usr/bin/env bash
# Deploys Kong Gateway (DB-less, config sourced from base.yaml + MongoDB via
# scripts/sync-kong-config.py, not the Kong Ingress Controller) + the demo
# app onto whatever cluster the current kubectl context points at.
#
# Usage: ./scripts/deploy.sh
# Optional env vars:
#   EXTRA_VALUES_FILE   Extra Helm values file layered on top of
#                        helm/values.yaml (e.g. helm/values-hust.yaml for
#                        the non-GKE `hust` cluster) — same pattern as
#                        deploy-local.sh + helm/values-local.yaml.
#   GRAFANA_NAMESPACE    Namespace to look for Grafana/publish the dashboard
#                        ConfigMap into (default: monitoring).
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
GRAFANA_NAMESPACE="${GRAFANA_NAMESPACE:-monitoring}"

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
# Deliberately NOT --wait here: a brand-new DB-less Kong pod has no config
# yet, so its readiness probe (/status/ready) fails until config is pushed
# below — waiting on Deployment readiness at this point would just time out
# (bootstrap deadlock, see manifests/kong-sync/admin-headless-service.yaml).
HELM_VALUES_ARGS=(-f "$REPO_ROOT/helm/values.yaml")
if [[ -n "${EXTRA_VALUES_FILE:-}" ]]; then
  echo "    layering extra values: $EXTRA_VALUES_FILE"
  HELM_VALUES_ARGS+=(-f "$EXTRA_VALUES_FILE")
fi
helm upgrade --install kong kong/kong \
  --namespace kong \
  --create-namespace \
  "${HELM_VALUES_ARGS[@]}" \
  --timeout 5m

echo "==> Publishing Kong config source files as ConfigMaps + the admin-sync headless Service"
echo "    (kong-sync-mongo Secret with the Mongo URI must already exist — see"
echo "     manifests/kong-sync/cronjob.yaml for the kubectl create secret command)"
kubectl create configmap kong-sync-script -n kong \
  --from-file=sync-kong-config.py="$REPO_ROOT/scripts/sync-kong-config.py" \
  --dry-run=client -o yaml | kubectl apply -f -
kubectl create configmap kong-declarative-base -n kong \
  --from-file=base.yaml="$REPO_ROOT/manifests/kong-declarative/base.yaml" \
  --dry-run=client -o yaml | kubectl apply -f -
kubectl apply -f "$REPO_ROOT/manifests/kong-sync/admin-headless-service.yaml"

echo "==> Installing the recurring Kong config sync (base.yaml + MongoDB customers)"
kubectl apply -f "$REPO_ROOT/manifests/kong-sync/cronjob.yaml"

echo "==> Running one sync now so the gateway has config immediately (breaks the bootstrap deadlock)"
kubectl create job --from=cronjob/kong-config-sync "kong-config-sync-boot-$(date +%s)" -n kong

echo "==> Waiting for Kong pods to become ready now that config is pushed"
kubectl rollout status deployment/kong-kong -n kong --timeout=180s

PROXY_TYPE=$(kubectl get svc kong-kong-proxy -n kong -o jsonpath='{.spec.type}' 2>/dev/null || true)
if [[ "$PROXY_TYPE" == "LoadBalancer" ]]; then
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
else
  echo "==> kong-kong-proxy is type $PROXY_TYPE (not LoadBalancer) — skipping external-IP wait."
  echo "    Reach it with: kubectl port-forward svc/kong-kong-proxy -n kong <local-port>:80"
fi

echo "==> Deploying demo app"
kubectl apply -f "$REPO_ROOT/manifests/demo-app/deployment.yaml"
kubectl apply -f "$REPO_ROOT/manifests/demo-app/service.yaml"

echo "==> Waiting for demo-app pods to be ready"
kubectl rollout status deployment/demo-app -n demo --timeout=120s

echo "==> Publishing the Grafana dashboard (customer/route traffic)"
if kubectl get namespace "$GRAFANA_NAMESPACE" >/dev/null 2>&1; then
  kubectl create configmap kong-customer-route-dashboard -n "$GRAFANA_NAMESPACE" \
    --from-file=kong-customer-dashboard.json="$REPO_ROOT/manifests/grafana/kong-customer-dashboard.json" \
    --dry-run=client -o yaml \
    | kubectl label -f - grafana_dashboard=1 --local -o yaml \
    | kubectl apply -f -
else
  echo "    no '$GRAFANA_NAMESPACE' namespace found — skipping."
  echo "    once Grafana is installed there (set GRAFANA_NAMESPACE if it lives elsewhere),"
  echo "    apply manually with:"
  echo "      kubectl create configmap kong-customer-route-dashboard -n $GRAFANA_NAMESPACE \\"
  echo "        --from-file=kong-customer-dashboard.json=manifests/grafana/kong-customer-dashboard.json \\"
  echo "        --dry-run=client -o yaml | kubectl label -f - grafana_dashboard=1 --local -o yaml | kubectl apply -f -"
  echo "    Note: this only auto-loads if that Grafana runs the dashboards sidecar"
  echo "    (kube-prometheus-stack default) watching the 'grafana_dashboard=1' label —"
  echo "    a standalone Grafana chart may need the JSON imported manually instead."
fi

echo
echo "Done. Proxy IP: ${IP:-<pending, re-run: kubectl get svc kong-kong-proxy -n kong>}"
echo "Run ./scripts/test.sh to smoke-test routing, key-auth, and rate-limiting."
