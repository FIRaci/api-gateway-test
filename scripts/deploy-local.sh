#!/usr/bin/env bash
# Deploys Kong Gateway (DB-less, config sourced from base.yaml + MongoDB via
# scripts/sync-kong-config.py, not the Kong Ingress Controller) + the demo
# app onto a local minikube cluster. Same manifests as scripts/deploy.sh, but layers
# helm/values-local.yaml on top (no GCP annotations, smaller footprint) and
# exposes the proxy via `kubectl port-forward` — no sudo required, unlike
# `minikube tunnel` which needs an interactive password to bind port 80.
#
# MongoDB (source of customer routes): MONGO_URI from the environment, else
# from the repo-root .env. With neither set, a throwaway
# in-cluster Mongo seeded with one sample customer is deployed
# (manifests/local/mongo.yaml). To sync from a real Mongo instead:
#   MONGO_URI='mongodb://user:pass@host:port/?directConnection=true&authSource=admin' ./scripts/deploy-local.sh
#
# The port-forward uses LOCAL_PORT (default 8000), or the next free port if
# that one is taken; the chosen port is printed and saved for scripts/test.sh.
#
# Usage: ./scripts/deploy-local.sh
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
LOCAL_PORT="${LOCAL_PORT:-8000}"

# Pick up MONGO_URI from the repo-root .env (same file web/server uses) when
# it isn't already set in the environment.
if [[ -z "${MONGO_URI:-}" && -f "$REPO_ROOT/.env" ]]; then
  MONGO_URI="$(grep -E '^MONGO_URI=' "$REPO_ROOT/.env" | tail -1 | cut -d= -f2- | sed -e 's/^["'\'']//' -e 's/["'\'']$//')"
fi

if ! command -v minikube >/dev/null; then
  echo "minikube not found. Install with: brew install minikube" >&2
  exit 1
fi

echo "==> Checking Docker"
if ! docker info >/dev/null 2>&1; then
  if [[ "$(uname)" == "Darwin" ]] && [[ -d /Applications/Docker.app ]]; then
    echo "    Docker daemon not running. Starting Docker Desktop..."
    open -a Docker
    for _ in $(seq 1 60); do
      docker info >/dev/null 2>&1 && break
      sleep 2
    done
  fi
  if ! docker info >/dev/null 2>&1; then
    echo "Docker daemon is not reachable. Start Docker Desktop (or your Docker runtime) and re-run." >&2
    exit 1
  fi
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

echo "==> Configuring the MongoDB source for the Kong config sync (kong-sync-mongo Secret)"
if [[ -n "${MONGO_URI:-}" ]]; then
  echo "    Using MONGO_URI from the environment"
  kubectl create secret generic kong-sync-mongo -n kong \
    --from-literal=uri="$MONGO_URI" \
    --dry-run=client -o yaml | kubectl apply -f -
elif kubectl get secret kong-sync-mongo -n kong >/dev/null 2>&1 \
  && [[ "$(kubectl get secret kong-sync-mongo -n kong -o jsonpath='{.metadata.labels.kong-local/managed}')" != "true" ]]; then
  echo "    Keeping existing kong-sync-mongo Secret (set MONGO_URI to override)"
else
  echo "    No MONGO_URI given — deploying a throwaway in-cluster MongoDB (manifests/local/mongo.yaml)"
  kubectl apply -f "$REPO_ROOT/manifests/local/mongo.yaml"
  kubectl create secret generic kong-sync-mongo -n kong \
    --from-literal=uri='mongodb://mongo-local.kong.svc.cluster.local:27017/?directConnection=true' \
    --dry-run=client -o yaml \
    | kubectl label --local -f - kong-local/managed=true -o yaml \
    | kubectl apply -f -
  kubectl rollout status deployment/mongo-local -n kong --timeout=180s
fi

echo "==> Publishing Kong config source files as ConfigMaps + the admin-sync headless Service"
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
# Clear out sync pods stuck from an earlier run (e.g. before the Secret
# existed) so they don't linger in CreateContainerConfigError.
kubectl delete jobs -n kong --field-selector status.successful=0 --ignore-not-found >/dev/null 2>&1 || true
BOOT_JOB="kong-config-sync-boot-$(date +%s)"
kubectl create job --from=cronjob/kong-config-sync "$BOOT_JOB" -n kong

echo "==> Waiting for the boot sync job ($BOOT_JOB) to push config to Kong"
if ! kubectl wait --for=condition=complete "job/$BOOT_JOB" -n kong --timeout=300s; then
  echo "Boot sync job did not complete. Its logs:" >&2
  kubectl logs -n kong "job/$BOOT_JOB" --tail=50 >&2 || true
  kubectl describe pod -n kong -l "job-name=$BOOT_JOB" | tail -15 >&2 || true
  exit 1
fi
kubectl logs -n kong "job/$BOOT_JOB" | grep -v '^WARNING\|InsecureRequestWarning\|warnings.warn' || true

echo "==> Waiting for demo-app and Kong to be ready"
kubectl rollout status deployment/demo-app -n demo --timeout=120s
kubectl rollout status deployment/kong-kong -n kong --timeout=180s

PF_LOG="$REPO_ROOT/.port-forward.log"
PF_PID_FILE="$REPO_ROOT/.port-forward.pid"
PF_PORT_FILE="$REPO_ROOT/.port-forward.port"

# Always restart the port-forward: `kubectl port-forward svc/...` pins to the
# pod it picked at start, so one left over from an earlier run can still be
# "alive" while pointing at a pod that no longer exists.
if [[ -f "$PF_PID_FILE" ]] && kill -0 "$(cat "$PF_PID_FILE")" 2>/dev/null; then
  echo "==> Stopping previous port-forward (pid $(cat "$PF_PID_FILE"))"
  kill "$(cat "$PF_PID_FILE")" 2>/dev/null || true
  sleep 1
fi

# Skip ports something else already listens on (e.g. a local dev server on
# 8000): otherwise kubectl silently binds only [::1] while 127.0.0.1 keeps
# hitting the other process.
port_busy() { lsof -nP -iTCP:"$1" -sTCP:LISTEN >/dev/null 2>&1; }
REQUESTED_PORT="$LOCAL_PORT"
while port_busy "$LOCAL_PORT"; do
  LOCAL_PORT=$((LOCAL_PORT + 1))
  if (( LOCAL_PORT > REQUESTED_PORT + 50 )); then
    echo "No free local port found in $REQUESTED_PORT-$LOCAL_PORT" >&2
    exit 1
  fi
done
if [[ "$LOCAL_PORT" != "$REQUESTED_PORT" ]]; then
  echo "    Port $REQUESTED_PORT is already in use by another process; using $LOCAL_PORT instead"
fi

echo "==> Starting 'kubectl port-forward' in the background: 127.0.0.1:$LOCAL_PORT -> kong-kong-proxy:80"
nohup kubectl port-forward --address 127.0.0.1 -n kong svc/kong-kong-proxy "$LOCAL_PORT:80" > "$PF_LOG" 2>&1 &
echo $! > "$PF_PID_FILE"
echo "$LOCAL_PORT" > "$PF_PORT_FILE"

for _ in $(seq 1 15); do
  curl -s -o /dev/null "http://127.0.0.1:$LOCAL_PORT/" && break
  kill -0 "$(cat "$PF_PID_FILE")" 2>/dev/null || break
  sleep 1
done
if ! curl -s -o /dev/null "http://127.0.0.1:$LOCAL_PORT/"; then
  echo "port-forward is not answering on 127.0.0.1:$LOCAL_PORT — see $PF_LOG" >&2
  echo "(is something else already using port $LOCAL_PORT? try LOCAL_PORT=8001 $0)" >&2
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
