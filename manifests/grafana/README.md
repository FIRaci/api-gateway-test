# Grafana dashboard: traffic per customer & route

`kong-customer-dashboard.json` is a Grafana dashboard built on the metrics
`manifests/kong/plugins/prometheus.yaml` / `manifests/kong-declarative/base.yaml`
already expose (`per_consumer`, `latency_metrics`, `bandwidth_metrics`):
requests/sec, avg + p95 latency, avg request/response payload size, and
status codes — all filterable by `consumer` and `route` via dashboard
variables.

It assumes **kube-prometheus-stack** is installed in the cluster (Grafana +
Prometheus in one release), which is what `helm/values.yaml`'s
`serviceMonitor.labels.release: prometheus` targets. If you're running a
different Prometheus/Grafana setup, import the JSON manually instead
(Grafana UI → Dashboards → Import → upload file) and point it at whatever
datasource has the Kong metrics.

`scripts/deploy.sh` publishes this JSON as a ConfigMap labeled
`grafana_dashboard: "1"` in the `monitoring` namespace — kube-prometheus-stack's
Grafana sidecar (`sidecar.dashboards.enabled: true`, the chart default)
watches for that label and auto-loads/reloads the dashboard, no manual
import step needed. If your kube-prometheus-stack release runs in a
different namespace, or the sidecar's `dashboardsConfigMaps.searchNamespace`
isn't `ALL`, edit the namespace in that deploy.sh step to match:
```
helm get values <release> -n <ns> | grep -A3 'dashboards:'
```

## Viewing it (localhost)

Grafana isn't exposed outside the cluster (same reasoning as the Kong Admin
API — see `helm/values.yaml`), so reach it with a port-forward:

```bash
kubectl -n monitoring port-forward svc/prometheus-grafana 3000:80
```

Then open **http://localhost:3000** and log in:

```bash
kubectl -n monitoring get secret prometheus-grafana \
  -o jsonpath='{.data.admin-password}' | base64 -d
```
(user: `admin`)

The dashboard shows up under Dashboards → "Kong - Traffic per Customer &
Route" within ~1 minute of the ConfigMap being applied (the sidecar polls
periodically).

If your Grafana release/service isn't named `prometheus-grafana`, find it
with:
```bash
kubectl -n monitoring get svc
```
