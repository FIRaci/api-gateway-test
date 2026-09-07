# Deprecated: no longer applied

Everything under this directory (`plugins/`, `examples/`, `customers/`,
`ingress.yaml`) was rendered into Kong's config by Kong Ingress Controller.
KIC is now disabled (`ingressController.enabled: false` in
[`helm/values.yaml`](../../helm/values.yaml)) and `scripts/deploy.sh` no
longer applies these files — keeping both would mean two independent
writers pushing to Kong's `/config` endpoint, which fight each other.

Kong's config now comes from two places, merged by
[`scripts/sync-kong-config.py`](../../scripts/sync-kong-config.py) and
pushed straight to the Admin API:

- **Static entities** (demo-app, examples, global plugins) —
  [`manifests/kong-declarative/base.yaml`](../kong-declarative/base.yaml),
  the declarative-format equivalent of what used to live in this directory.
- **Per-customer entities** (e.g. `uhd`) — the `customers` collection in
  MongoDB (`gateway-routing` db), not a YAML file per customer. See the
  docstring in `sync-kong-config.py` for the document shape, and
  [`manifests/kong-sync/cronjob.yaml`](../kong-sync/cronjob.yaml) for how the
  sync runs on a schedule.

This directory is kept only as a historical reference for what the
DB-less/KIC-generated config used to look like. Files here are not read by
anything anymore.
