#!/usr/bin/env bash
# Deploys Kong Gateway (DB-less, config sourced from base.yaml + MongoDB via
# scripts/sync-kong-config.py, not the Kong Ingress Controller) + the demo
# app onto a local minikube cluster. Same manifests as scripts/deploy.sh, but layers
# helm/values-local.yaml on top (no GCP annotations, smaller footprint) and
# exposes the proxy via `kubectl port-forward` — no sudo required, unlike
# `minikube tunnel` which needs an interactive password to bind port 80.
#
# Usage: ./scripts/deploy-local.sh
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
LOCAL_PORT="${LOCAL_PORT:-8000}"

if ! command -v minikube >/dev/null; then
  echo "minikube not found. Install with: brew install minikube" >&2
  exit 1
fi

echo "==> Checking minikube status"
if ! minikube status >/dev/null 2>&1; then
  echo "    minikube is not running. Starting it (docker driver, 4 CPU / 6GB)..."
  minikube start --driver=docker --cpus=4 --memory=6g --kubernetes-version=stable
fi
kubectl config use-context minikube

echo "==> Creating namespaces"
kubectl apply -f "$REPO_ROOT/manifests/00-namespace.yaml"

echo "==> Adding/updating the Kong Helm repo"
helm repo add kong https://charts.konghq.com >/dev/null 2>&1 || true
helm repo update kong >/dev/null

echo "==> Installing Kong Gateway via Helm (DB-less mode, ingress controller disabled, local overrides)"
# Deliberately NOT --wait here: a brand-new DB-less Kong pod has no config
# yet, so its readiness probe (/status/ready) fails until config is pushed
# below — waiting on Deployment readiness at this point would just time out
# (bootstrap deadlock, see manifests/kong-sync/admin-headless-service.yaml).
helm upgrade --install kong kong/kong \
  --namespace kong \
  --create-namespace \
  -f "$REPO_ROOT/helm/values.yaml" \
  -f "$REPO_ROOT/helm/values-local.yaml" \
  --skip-crds \
  --timeout 5m

echo "==> Deploying demo app"
kubectl apply -f "$REPO_ROOT/manifests/demo-app/deployment.yaml"
kubectl apply -f "$REPO_ROOT/manifests/demo-app/service.yaml"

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

echo "==> Running one sync now so the gateway has config immediately"
kubectl create job --from=cronjob/kong-config-sync "kong-config-sync-boot-$(date +%s)" -n kong

echo "==> Waiting for demo-app and Kong to be ready"
kubectl rollout status deployment/demo-app -n demo --timeout=120s
kubectl rollout status deployment/kong-kong -n kong --timeout=180s || true

PF_LOG="$REPO_ROOT/.port-forward.log"
PF_PID_FILE="$REPO_ROOT/.port-forward.pid"
PF_PORT_FILE="$REPO_ROOT/.port-forward.port"

if [[ -f "$PF_PID_FILE" ]] && kill -0 "$(cat "$PF_PID_FILE")" 2>/dev/null; then
  echo "==> port-forward already running (pid $(cat "$PF_PID_FILE"), port $(cat "$PF_PORT_FILE" 2>/dev/null || echo "$LOCAL_PORT"))"
else
  echo "==> Starting 'kubectl port-forward' in the background: localhost:$LOCAL_PORT -> kong-kong-proxy:80"
  nohup kubectl port-forward -n kong svc/kong-kong-proxy "$LOCAL_PORT:80" > "$PF_LOG" 2>&1 &
  echo $! > "$PF_PID_FILE"
  echo "$LOCAL_PORT" > "$PF_PORT_FILE"
  sleep 3
fi

if ! kill -0 "$(cat "$PF_PID_FILE")" 2>/dev/null; then
  echo "port-forward failed to start — see $PF_LOG" >&2
  exit 1
fi

echo
echo "Done. Proxy reachable at: http://127.0.0.1:$LOCAL_PORT"
echo "Run ./scripts/test.sh to smoke-test routing, key-auth, and rate-limiting."
echo "(Stop the port-forward later with: kill \$(cat $PF_PID_FILE), or run make clean-local)"
echo
echo "Want a real LoadBalancer IP instead of port-forward? Run 'minikube tunnel' yourself"
echo "in a separate terminal (it needs an interactive sudo prompt to bind port 80) and use"
echo "the IP from: kubectl get svc kong-kong-proxy -n kong"
