#!/usr/bin/env bash
# Installs kube-prometheus-stack on the USTH GKE cluster.
# Prerequisite: GKE IAM that can create/delete ClusterRoles
# (roles/container.admin). roles/editor is NOT enough.
set -euo pipefail
REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CONTEXT="${KUBECTL_CONTEXT:-usth}"

echo "==> kubectl context: $(kubectl config current-context)"
if [[ "$(kubectl config current-context)" != "$CONTEXT" ]]; then
  echo "Expected context '$CONTEXT'. Switch with: kubectl config use-context $CONTEXT" >&2
  exit 1
fi

echo "==> Checking ClusterRole IAM"
if ! kubectl auth can-i create clusterroles >/dev/null 2>&1; then
  echo "ERROR: cannot create ClusterRoles." >&2
  echo "Ask a project owner (usth-edu) to grant you roles/container.admin:" >&2
  echo "  gcloud projects add-iam-policy-binding usth-edu \\" >&2
  echo "    --member=\"user:\$(gcloud config get-value account)\" \\" >&2
  echo "    --role=roles/container.admin" >&2
  exit 1
fi

helm repo add prometheus-community https://prometheus-community.github.io/helm-charts >/dev/null 2>&1 || true
helm repo update prometheus-community >/dev/null

echo "==> helm upgrade --install prometheus ..."
helm upgrade --install prometheus prometheus-community/kube-prometheus-stack \
  -n monitoring --create-namespace \
  -f "$REPO_ROOT/helm/monitoring/values-usth.yaml" \
  --timeout 10m

echo "==> Waiting for pods"
kubectl -n monitoring rollout status deploy/prometheus-grafana --timeout=300s || true
kubectl -n monitoring get pods
kubectl get servicemonitor -n monitoring
echo "Done. Port-forward Grafana:"
echo "  kubectl -n monitoring port-forward svc/prometheus-grafana 3000:80"
