# Traffic dashboard (Prometheus + Grafana)

`manifests/kong/plugins/global-access-log.yaml` (the `file-log` plugin) gives
you a raw, per-request audit trail via `kubectl logs`. That's the wrong tool
for "how much traffic is each API getting" — you'd be aggregating JSON log
lines by hand. `manifests/kong/plugins/prometheus.yaml` gives you counters
and histograms already broken out by service/route/consumer, which is what a
dashboard should be built on.

## 1. Apply the plugin

```bash
kubectl apply -f manifests/kong/plugins/prometheus.yaml
```

Verify it's exposing metrics (from inside the cluster, or via port-forward):

```bash
kubectl -n kong port-forward deploy/kong-kong 8100:8100
curl -s localhost:8100/metrics | grep kong_http_requests_total | head
```

## 2. Get Prometheus scraping it

**If you already run the Prometheus Operator** (kube-prometheus-stack, etc.),
flip `serviceMonitor.enabled: true` in `helm/values.yaml` and re-run
`make deploy` (or `helm upgrade`). Confirm the value's shape first —
`helm show values kong/kong | grep -A5 serviceMonitor` — since it varies a
bit across chart versions.

**If you don't have Prometheus yet**, the quickest path on GKE:

```bash
helm repo add prometheus-community https://prometheus-community.github.io/helm-charts
helm repo update
helm install prometheus prometheus-community/kube-prometheus-stack -n monitoring --create-namespace
```

For the **USTH** GKE cluster, use the dedicated values file (release name
`prometheus` so Kong's `serviceMonitor.labels.release: prometheus` matches):

```bash
# Needs roles/container.admin (or equivalent ClusterRole create/delete IAM).
# roles/editor alone is not enough on GKE.
helm upgrade --install prometheus prometheus-community/kube-prometheus-stack \
  -n monitoring --create-namespace \
  -f helm/monitoring/values-usth.yaml \
  --timeout 10m
```

This installs the Operator (which the `serviceMonitor` block above targets)
plus Grafana and Alertmanager in one shot. Then set `serviceMonitor.enabled:
true` as above.

**Without the Operator at all**, add a plain scrape config to whatever
Prometheus you run, pointed at `kong-kong-status.kong.svc:8100/metrics`.

## 3. Open Grafana in your browser

If you installed `kube-prometheus-stack` as above, it already deployed
Grafana — it's just not exposed outside the cluster yet.

**Quick look (port-forward, no public exposure):**

```bash
kubectl -n monitoring port-forward svc/prometheus-grafana 3000:80
```

Then open http://localhost:3000. Login is `admin` / the generated password:

```bash
kubectl -n monitoring get secret prometheus-grafana \
  -o jsonpath='{.data.admin-password}' | base64 -d; echo
```

(Service name is usually `prometheus-grafana` — confirm with `kubectl -n
monitoring get svc` if your Helm release name differs from `prometheus`;
it's `<release-name>-grafana`.)

**Persistent access instead of port-forward:** add an `Ingress` for
`prometheus-grafana` through your existing Kong proxy (reuse the same
pattern as `manifests/kong/ingress.yaml`, just pointed at the Grafana
Service/port 80) or set `service.type: LoadBalancer` on Grafana via the
`kube-prometheus-stack` values. Either way, put `key-auth` (or real SSO) in
front of it — Grafana's own login is not enough to expose it on a public
IP unattended, and there's no plugin here doing that for you by default.

## 4. Build the dashboard

Import Kong's official community dashboard as a starting point — Grafana UI
→ Dashboards → New → Import → dashboard ID **7424** (or
https://grafana.com/grafana/dashboards/7424), pick your Prometheus
datasource. It already has panels for request rate, latency percentiles, and
status codes.

To break panels out **per API** (service/route) rather than gateway-wide,
the key label is `service` (or `route`) that the plugin attaches to every
metric. Useful PromQL to adapt or add as new panels:

```promql
# Requests/sec per API (service), last 5m
sum by (service) (rate(kong_http_requests_total[5m]))

# Requests/sec per API per client
sum by (service, consumer) (rate(kong_http_requests_total[5m]))

# p99 latency per API
histogram_quantile(0.99, sum by (service, le) (rate(kong_request_latency_ms_bucket[5m])))

# Error rate (5xx) per API
sum by (service) (rate(kong_http_requests_total{code=~"5.."}[5m]))
  /
sum by (service) (rate(kong_http_requests_total[5m]))
```

`consumer` labels only appear because `per_consumer: true` is set in
`manifests/kong/plugins/prometheus.yaml` — without it, the plugin only knows
service/route/status, not who called it.

> **Label collision gotcha** (confirmed on this setup, worth knowing before
> you debug it yourself): the ServiceMonitor's Kubernetes service-discovery
> also produces a `service`/`route`/`namespace`/`pod` label per target
> (from the k8s `Service`/`Pod` doing the scraping), which collides with
> Kong's own `service`/`route` labels on each metric. Without
> `honorLabels: true` on the ServiceMonitor (already set in
> `helm/values.yaml`), Prometheus keeps its own k8s-derived `service` label
> (e.g. `kong-kong-proxy`) and silently renames Kong's to
> `exported_service` — every query above would then need `exported_service`
> instead, and the imported Grafana dashboard's built-in panels (which
> expect Kong's plain `service` label) would show the wrong groupings
> without erroring. If your metrics are grouped by k8s Service name instead
> of by API, this is why.

## When you'd want the raw logs instead

Prometheus counters answer "how much/how fast/how often" per API. They don't
answer "show me the exact request that failed at 14:32" — for that, keep
using `global-access-log.yaml` (or its durable version — `http-log`/`syslog`
shipping to Loki/ELK/Cloud Logging) and search the individual log lines. The
two are complementary, not a replacement for each other.
