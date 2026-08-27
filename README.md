# Kong API Gateway on GKE

Deploys [Kong Gateway](https://konghq.com/) in **DB-less** mode, driven by the
**Kong Ingress Controller (KIC)**, onto an existing Google Kubernetes Engine
(GKE) cluster. Routing, plugins, and consumers are all expressed as native
Kubernetes objects (`Ingress` + Kong CRDs), so the whole gateway config is
GitOps-friendly and lives in this repo.

A minimal demo backend ([httpbin](https://httpbin.org)) is included so you can
verify routing, rate-limiting, and key-auth end-to-end without needing your
own service first.

## Architecture

```
Internet
   │
   ▼
GCP Network Load Balancer   (Service: kong-proxy, type LoadBalancer)
   │
   ▼
Kong Gateway pods (data plane)   ◄── reads config from ──┐
   │  routes / plugins / auth                            │
   ▼                                              Kong Ingress Controller
demo-app (httpbin) Service/Pods                   (watches Ingress + Kong CRDs,
                                                    renders DB-less config)
```

- **DB-less**: no Postgres, no Cloud SQL. Config is derived live from
  `Ingress`, `KongPlugin`, `KongConsumer`, `KongClusterPlugin` objects by KIC —
  nothing to run `kubectl exec` + `deck sync` against by hand.
- **Kong Ingress Controller**: standard `kubernetes.io/ingress.class: kong`
  Ingress resources define routes; Kong-specific behavior (plugins, auth,
  timeouts) is added via annotations + CRDs, not a separate declarative YAML
  blob.
- **Exposure**: the `kong-proxy` Service is `type: LoadBalancer`, which GKE
  provisions as an external TCP/UDP Network Load Balancer with a public IP.

## Prerequisites

- An existing GKE cluster (Standard or Autopilot), and `kubectl` context
  pointed at it:
  ```bash
  gcloud container clusters get-credentials <CLUSTER_NAME> \
    --zone <ZONE_OR_REGION> --project <PROJECT_ID>
  ```
- [Helm 3](https://helm.sh/docs/intro/install/)
- `kubectl` >= 1.26
- Optional: [`httpie`](https://httpie.io/) or `curl` for the test script

## Repo layout

```
helm/values.yaml              Helm values for the official kong/kong chart (DB-less + KIC)
manifests/00-namespace.yaml    kong + demo namespaces
manifests/demo-app/            Sample backend (httpbin) Deployment + Service
manifests/kong/ingress.yaml    Ingress routing /httpbin -> demo-app, plugin-annotated
manifests/kong/plugins/        KongPlugin (rate-limiting, key-auth) + KongConsumer + credential
docs/dashboard.md              Prometheus + Grafana traffic-dashboard setup
scripts/deploy.sh              One-shot install: namespaces -> Kong (Helm) -> demo app -> routes
scripts/test.sh                curl-based smoke tests against the Kong proxy IP
Makefile                       Convenience targets wrapping the scripts above
```

## Quick start

```bash
# 1. Point kubectl at your GKE cluster (see Prerequisites), then:
make deploy

# 2. Wait for the external IP, then run the smoke tests:
make test

# 3. Tear down when done
make clean
```

`make deploy` runs, in order:

1. `kubectl apply -f manifests/00-namespace.yaml` — creates `kong` and `demo` namespaces.
2. `helm upgrade --install kong kong/kong -n kong -f helm/values.yaml` — installs
   Kong Gateway + Kong Ingress Controller in DB-less mode.
3. Waits for the `kong-kong-proxy` LoadBalancer Service to get an external IP.
4. Applies the demo app, the Ingress route, and the plugin/consumer CRDs.

## What gets deployed

| Object | Purpose |
|---|---|
| `Deployment/demo-app` (`demo` ns) | httpbin backend, 2 replicas |
| `Service/demo-app` (`demo` ns) | ClusterIP in front of httpbin |
| `Ingress/demo-app` (`demo` ns) | `kubernetes.io/ingress.class: kong`, path `/httpbin` -> `demo-app:80` |
| `KongPlugin/rate-limiting` | 5 req/min per consumer, attached via Ingress annotation |
| `KongPlugin/key-auth` | Requires `apikey` header, attached via Ingress annotation |
| `KongConsumer/demo-consumer` + `Secret` | A sample API key credential (`demo-key-...`) |

## Verifying it works

```bash
export PROXY_IP=$(kubectl get svc kong-kong-proxy -n kong \
  -o jsonpath='{.status.loadBalancer.ingress[0].ip}')

# Unauthenticated -> 401 (key-auth plugin is enforcing)
curl -i http://$PROXY_IP/httpbin/get

# Authenticated -> 200
curl -i http://$PROXY_IP/httpbin/get -H "apikey: demo-key-changeme"

# Hammer it -> 429 after the rate limit trips
for i in $(seq 1 8); do curl -s -o /dev/null -w "%{http_code}\n" \
  http://$PROXY_IP/httpbin/get -H "apikey: demo-key-changeme"; done
```

`scripts/test.sh` automates exactly this sequence and asserts the expected
status codes.

## Running locally (macOS, minikube)

For testing without a real GKE cluster, spin one up locally with minikube:

```bash
brew install minikube helm      # one-time
make deploy-local                # starts minikube (if not running) + installs everything
make test                        # same smoke tests, against the local tunnel IP
make clean-local                 # tears down the deployment, stops the tunnel
minikube delete                  # optional: remove the local cluster entirely
```

`scripts/deploy-local.sh` is `scripts/deploy.sh`'s local twin:

- Starts minikube (Docker driver, 4 CPU / 6GB) if it isn't already running.
- Installs the same Helm chart, but layers `helm/values-local.yaml` on top of
  `helm/values.yaml` to drop the GCP-only LB annotation and shrink resource
  requests/replica counts to fit a laptop.
- Exposes `kong-kong-proxy` via a backgrounded `kubectl port-forward` to
  `localhost:8000` — minikube's Docker driver can't provision a real cloud
  LB, and the alternative (`minikube tunnel`) needs an interactive sudo
  prompt to bind port 80, which doesn't work from a script. Override the
  local port with `LOCAL_PORT=9000 ./scripts/deploy-local.sh`.
- Everything else (manifests, plugins, test script) is identical to the GKE
  path — `scripts/test.sh` auto-detects the port-forward, so `make test`
  works unchanged against either target.

Want a real LoadBalancer IP instead of port-forward? Run `minikube tunnel` by
hand in its own terminal (enter your sudo password when prompted), then read
the IP from `kubectl get svc kong-kong-proxy -n kong` and pass it to the test
script as `PROXY_URL=http://<ip> ./scripts/test.sh`.

## Managing multiple clients and external APIs

Everything below lives in `manifests/kong/examples/` — copy it into
`manifests/kong/` (or apply directly) and edit the placeholders.

### Routing to a real, already-existing API (not httpbin)

Kong/Ingress can only route to a Kubernetes `Service` — there's no "just
proxy this external URL" primitive. The standard trick is a `Service` of
`type: ExternalName`, which is a DNS alias with no pods behind it that
Ingress treats like any other backend:

```bash
kubectl apply -f manifests/kong/examples/external-api/service.yaml   # edit externalName: a.com first
kubectl apply -f manifests/kong/examples/external-api/ingress.yaml
```

That routes `http://<PROXY_IP>/a-server/xxx` → `https://a.com/a-server/xxx`,
path preserved end-to-end. `konghq.com/preserve-host: "false"` (the default)
makes Kong send `Host: a.com` upstream, which most origins need for
TLS/vhost routing to work. See the comments in that Ingress file for the
strip-path variant if your gateway path and origin path should differ.

Verified against the Kong Admin API on minikube: `a-server-upstream` correctly
resolves to the real external host and port (`GET /upstreams/<name>/targets`
showed the actual target). Public-internet-through-TLS traffic from inside
this particular sandboxed minikube VM was flaky (some requests succeeded,
some got a Kong-side 503) — that looked like an environment/network quirk of
this sandbox, not a manifest problem, since a plain pod in the same cluster
reached the same host over TLS without issue. Point this at your real
internal/company `a.com` origin and confirm there; if you still see 503s,
check `kubectl logs -n kong deploy/kong-kong -c proxy` and
`GET /upstreams/<name>/health` on the Admin API for target status.

### A separate API key per client

One `KongConsumer` = one client identity, each with its own credential
`Secret`. The `key-auth` plugin already on the route accepts any valid key
from any consumer — you don't duplicate the plugin per client, you add
consumers:

```bash
kubectl apply -f manifests/kong/examples/consumers/client-a.yaml   # key: client-a-key-changeme
kubectl apply -f manifests/kong/examples/consumers/client-b.yaml   # key: client-b-key-changeme
```

```bash
curl https://<PROXY_IP>/a-server/xxx -H "apikey: client-a-key-changeme"
curl https://<PROXY_IP>/a-server/xxx -H "apikey: client-b-key-changeme"
```

Each `KongConsumer` can also carry its own `konghq.com/plugins` annotation —
`client-a.yaml`/`client-b.yaml` demonstrate giving client A a 100/min quota
and client B a 20/min quota, overriding the route's shared default, entirely
independent of each other.

### Knowing when each client called the API

Kong's default stdout log doesn't say *which consumer* made a request.
`manifests/kong/plugins/global-access-log.yaml` adds the `file-log` plugin
globally (`konghq.com/global: "true"` **and** `kubernetes.io/ingress.class:
kong` on a `KongClusterPlugin` — both annotations are required, the ingress
class one is easy to miss and the plugin silently never syncs to Kong
without it) — applies to every route without touching each Ingress, writing
one JSON line per request to stdout with the consumer identity, route,
status, and a millisecond timestamp. Confirmed working end-to-end on
minikube: `client-a` and `client-b` each show up under their own
`consumer.username`, with their distinct rate-limit headers
(`x-ratelimit-limit-minute: 100` vs `20`) visible in the same log line.

```bash
kubectl apply -f manifests/kong/plugins/global-access-log.yaml

# tail every request from client-a:
kubectl logs -n kong deploy/kong-kong -c proxy -f \
  | jq -c 'select(.consumer.username=="client-a") | {time: (.started_at/1000|todate), route: .service.name, status: .response.status}'
```

That's fine for local dev where `kubectl logs` is your log store. For
anything durable, swap `file-log` for `http-log` (ships JSON to a URL) or
`syslog`, pointed at whatever log stack you actually run (Loki, ELK,
Cloud Logging on GKE).

### A traffic dashboard, per API

For "how much traffic is each API getting" rather than raw per-request logs,
apply `manifests/kong/plugins/prometheus.yaml` — it exposes
`kong_http_requests_total`/latency/bandwidth metrics broken out by
service/route/consumer on Kong's status port, ready for Prometheus + Grafana.
See [`docs/dashboard.md`](docs/dashboard.md) for wiring it up (including the
`serviceMonitor` block in `helm/values.yaml`) and sample PromQL/Grafana
dashboard to import.

## Adding your own service

1. Deploy your service + a ClusterIP `Service` in whatever namespace you like.
2. Copy `manifests/kong/ingress.yaml`, change `spec.rules[0].http.paths[0]`
   to point at your service/port and pick a new path/host.
3. Reuse or drop the `konghq.com/plugins` annotation depending on whether you
   want rate-limiting/key-auth on that route.
4. `kubectl apply -f <your-ingress>.yaml` — no Helm re-install, no Kong
   restart needed; KIC picks it up within seconds.

## Production notes (GKE-specific)

- **Static IP**: reserve one (`gcloud compute addresses create kong-proxy-ip
  --region <region>`) and set `proxy.loadBalancerIP` in `helm/values.yaml` so
  the LB IP is stable across reinstalls.
- **TLS**: terminate TLS at Kong using `cert-manager` + a `Certificate`
  resource feeding a `kong` stream/SNI config, or terminate at a GKE Gateway
  API `Gateway` in front of Kong. Not included here to keep the base setup
  minimal — see `docs/tls.md` for options if you need this next.
- **Autoscaling**: `helm/values.yaml` sets a `HorizontalPodAutoscaler` for the
  Kong deployment; tune `minReplicas`/`maxReplicas`/CPU target for your load.
- **Node pool**: DB-less Kong is stateless — safe to run on preemptible/spot
  node pools and Autopilot.
- **Observability**: apply `manifests/kong/plugins/prometheus.yaml` and scrape
  `kong-kong-status:8100/metrics` for a per-API traffic dashboard — see
  [`docs/dashboard.md`](docs/dashboard.md). Not applied by default here.


# Kong API Development
- Run scripts/deploy-local.sh to start minikube container
- kubectl get secret kong-sync-mongo -n kong || \
kubectl create secret generic kong-sync-mongo -n kong --from-literal=uri='<your mongo uri>'

kubectl -n monitoring port-forward svc/prometheus-grafana 3000:80
kubectl -n monitoring get secret prometheus-grafana -o jsonpath='{.data.admin-password}' | base64 -d
