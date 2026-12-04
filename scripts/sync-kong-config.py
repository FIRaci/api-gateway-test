#!/usr/bin/env python3
"""
Reads customer routing config from MongoDB, merges it with the static base
config (manifests/kong-declarative/base.yaml), and pushes the result to
Kong's Admin API as one declarative config (DB-less mode).

This is the sole writer of Kong's config now that Kong Ingress Controller is
disabled (helm/values.yaml). Run it after every change to the `customers`
collection — as a one-off (`python3 sync-kong-config.py`), or on a schedule
via manifests/kong-sync/cronjob.yaml.

Mongo document shape, db `gateway-routing`, collection `customers`:

    {
      "_id": "uhd",                 # slug -> Kong service/consumer name
      "enabled": true,               # false/missing-and-falsy = skip this customer
      "upstream": {
        "protocol": "https",
        "host": "e.uhd.edu.vn",
        "port": 443,
        "path": "/api/app/v2"    # optional base path prepended to every route's
                                  # path below (e.g. route "/foo" -> upstream
                                  # "/api/app/v2/foo"); omit when the upstream
                                  # has no shared path prefix
      },
      "auth": {
        "apiKey": "uhd-key-changeme"          # what the CLIENT sends Kong (key-auth),
                                               # shared by every route below
      },
      "routes": [                              # one customer can expose many routes;
        {                                      # each becomes its own Kong route
          "id": "ds-search",                   # -> Kong route name customer-<slug>-<id>
          "enabled": true,                     # false = omit this route from Kong config
          "path": "/ds-search",
          "stripPath": false,
          "preserveHost": false,
          "upstream": {                         # optional; per-field override of the
            "protocol": "https",                # customer-level upstream above. Any key may
            "host": "search.uhd.edu.vn",        # be omitted to fall back to the customer
            "port": 8443,                       # value ("path": "" means no base path). A
            "path": "/db-api/api/test"          # route whose effective upstream differs from
          },                                    # the customer's gets its own Kong service,
                                                # customer-<slug>-<id> (Kong binds the upstream
                                                # to a service, not a route). "host" must be a
                                                # bare hostname: no scheme, port or path.
                                                # With stripPath: true and a "path", a request
                                                # to exactly the route path is forwarded to
                                                # exactly <protocol>://<host>:<port><path>
          "methods": ["GET"],                  # optional; omit to match any method. Required
                                                # whenever two routes on the same customer share
                                                # a "path" (Kong route matching has no other way
                                                # to disambiguate them, and will misroute or
                                                # refuse to load otherwise)
          "upstreamAuthHeader": {               # optional; Kong injects this header
            "name": "Authorization",            # upstream for this route only
            "value": "Bearer BKA1234587@"
          }
        }
      ],
      "rateLimit": {"minute": 60, "policy": "local"}   # optional, per customer (consumer-level)
    }

Env vars:
    MONGO_URI          e.g. mongodb://user:pass@host:27018/?directConnection=true&authSource=admin
    MONGO_DB           default: gateway-routing
    MONGO_COLLECTION   default: customers
    KONG_ADMIN_HOST    default: kong-admin-sync.kong.svc.cluster.local — a headless
                       Service (manifests/kong-sync/admin-headless-service.yaml),
                       NOT the normal kong-kong-admin ClusterIP Service. DNS on a
                       headless Service returns every pod IP (ready or not), and
                       each one gets pushed individually — see push_config().
                       Pushing to the normal load-balanced admin Service would
                       only ever reach one replica per run, leaving the others
                       on stale config.
    KONG_ADMIN_PORT    default: 8444
    BASE_CONFIG_PATH   default: manifests/kong-declarative/base.yaml
"""
import copy
import os
import socket
import sys

import requests
import yaml
from pymongo import MongoClient

MONGO_URI = os.environ["MONGO_URI"]  # required — no default, never hardcode this
MONGO_DB = os.environ.get("MONGO_DB", "gateway-routing")
MONGO_COLLECTION = os.environ.get("MONGO_COLLECTION", "customers")
KONG_ADMIN_HOST = os.environ.get("KONG_ADMIN_HOST", "kong-admin-sync.kong.svc.cluster.local")
KONG_ADMIN_PORT = os.environ.get("KONG_ADMIN_PORT", "8444")
BASE_CONFIG_PATH = os.environ.get(
    "BASE_CONFIG_PATH",
    os.path.join(os.path.dirname(__file__), "..", "manifests", "kong-declarative", "base.yaml"),
)


def _auth_header_plugin(header: dict) -> dict:
    return {
        "name": "request-transformer",
        "config": {
            "remove": {"headers": [header["name"]]},
            "add": {"headers": [f"{header['name']}:{header['value']}"]},
        },
    }


def customer_to_entities(doc: dict) -> tuple[list[dict], dict]:
    """Render one Mongo customer document into Kong declarative entities:
    a list of services plus one consumer, name-spaced as customer-<slug>.
    A customer can expose multiple routes (doc["routes"]); each becomes its
    own Kong route. Routes that use the customer-level upstream host/port
    share the customer-<slug> service; a route whose own "upstream" sets a
    different host and/or port (each falling back to the customer value when
    omitted) goes on a dedicated customer-<slug>-<route id> service, since
    Kong binds the upstream to a service rather than a route. Each route may
    set its own upstreamAuthHeader (no customer-level default). Routes with
    enabled=false are skipped (missing/true counts as enabled)."""
    slug = doc["_id"]
    name = f"customer-{slug}"
    upstream = doc["upstream"]
    default_target = (
        upstream["protocol"],
        upstream["host"],
        upstream.get("port", 443),
        upstream.get("path", ""),
    )

    def service_entity(service_name: str, target: tuple, routes: list[dict]) -> dict:
        protocol, host, port, path = target
        # A host carrying a scheme, port or path (e.g. "e.hust.edu.vn/db-api")
        # would silently produce a wrong URL like http://host/path:port —
        # reject it so the customer gets skipped with a clear reason instead.
        if any(c in str(host) for c in "/:?#"):
            raise ValueError(
                f"service {service_name}: upstream host {host!r} must be a bare hostname "
                "(put the scheme in 'protocol', the port in 'port', the path in 'path')"
            )
        return {
            "name": service_name,
            "url": f"{protocol}://{host}:{port}{path}",
            "routes": routes,
            "plugins": [{"name": "key-auth", "config": {"key_names": ["apikey"]}}],
        }

    default_routes = []
    override_services = []
    for route_cfg in doc["routes"]:
        if route_cfg.get("enabled") is False:
            continue
        route_id = route_cfg["id"]
        header = route_cfg.get("upstreamAuthHeader")
        kong_route = {
            "name": f"{name}-{route_id}",
            "paths": [route_cfg["path"]],
            "strip_path": route_cfg.get("stripPath", False),
            "preserve_host": route_cfg.get("preserveHost", False),
        }
        if route_cfg.get("methods"):
            kong_route["methods"] = route_cfg["methods"]
        if header:
            kong_route["plugins"] = [_auth_header_plugin(header)]

        route_upstream = route_cfg.get("upstream") or {}
        protocol = route_upstream.get("protocol") or default_target[0]
        target = (
            protocol,
            route_upstream.get("host") or default_target[1],
            # A route that switches protocol without naming a port gets that
            # protocol's default port, not the customer's (e.g. https -> 443,
            # not the customer's http :4011).
            route_upstream.get("port")
            or (default_target[2] if protocol == default_target[0]
                else (443 if protocol == "https" else 80)),
            route_upstream.get("path", default_target[3]),
        )
        if target == default_target:
            default_routes.append(kong_route)
        else:
            try:
                override_services.append(
                    service_entity(f"{name}-{route_id}", target, [kong_route])
                )
            except ValueError as e:
                # Only this route is broken; keep the customer's other routes up.
                print(f"  ! skipping route '{slug}/{route_id}': {e}", file=sys.stderr)

    if not default_routes and not override_services:
        raise ValueError("no enabled routes")

    services = []
    if default_routes:
        services.append(service_entity(name, default_target, default_routes))
    services.extend(override_services)

    consumer = {
        "username": slug,
        "keyauth_credentials": [{"key": doc["auth"]["apiKey"]}],
    }
    if doc.get("rateLimit"):
        consumer["plugins"] = [{"name": "rate-limiting", "config": doc["rateLimit"]}]

    return services, consumer


def build_config() -> dict:
    with open(BASE_CONFIG_PATH) as f:
        config = yaml.safe_load(f)

    client = MongoClient(MONGO_URI, serverSelectionTimeoutMS=5000)
    customers = list(client[MONGO_DB][MONGO_COLLECTION].find({"enabled": {"$ne": False}}))

    config = copy.deepcopy(config)
    config.setdefault("services", [])
    config.setdefault("consumers", [])

    skipped = []
    for doc in customers:
        try:
            services, consumer = customer_to_entities(doc)
        except KeyError as e:
            skipped.append((doc.get("_id", "<unknown>"), f"missing field {e}"))
            continue
        except ValueError as e:
            skipped.append((doc.get("_id", "<unknown>"), str(e)))
            continue
        config["services"].extend(services)
        config["consumers"].append(consumer)

    if skipped:
        for slug, reason in skipped:
            print(f"  ! skipping customer '{slug}': {reason}", file=sys.stderr)

    print(f"  loaded {len(customers) - len(skipped)} customer(s) from Mongo")
    return config


def resolve_pod_ips() -> list[str]:
    """DNS on the headless kong-admin-sync Service returns one A record per
    pod (ready or not) — see admin-headless-service.yaml. That's how this
    reaches every replica instead of whatever one pod a normal ClusterIP
    Service's load-balancing happens to pick."""
    infos = socket.getaddrinfo(KONG_ADMIN_HOST, int(KONG_ADMIN_PORT), proto=socket.IPPROTO_TCP)
    ips = sorted({info[4][0] for info in infos})
    if not ips:
        raise RuntimeError(f"no addresses resolved for {KONG_ADMIN_HOST}")
    return ips


def push_config(config: dict) -> None:
    rendered = yaml.safe_dump(config, sort_keys=False)
    ips = resolve_pod_ips()
    print(f"  resolved {len(ips)} Kong pod(s) behind {KONG_ADMIN_HOST}: {ips}")
    failures = []
    for ip in ips:
        try:
            # verify=False: this is a pod IP, not a name any cert covers, and
            # the admin API is unreachable outside the cluster network to
            # begin with (helm/values.yaml `admin.type: ClusterIP`) — network
            # access control is what actually protects this endpoint.
            resp = requests.post(
                f"https://{ip}:{KONG_ADMIN_PORT}/config",
                params={"check_hash": "1"},
                files={"config": ("kong.yaml", rendered)},
                timeout=15,
                verify=False,
            )
            resp.raise_for_status()
            print(f"  pushed config to {ip}:{KONG_ADMIN_PORT} -> HTTP {resp.status_code}")
        except requests.RequestException as e:
            failures.append((ip, e))
            print(f"  ! failed pushing to {ip}:{KONG_ADMIN_PORT}: {e}", file=sys.stderr)

    if failures:
        raise SystemExit(f"{len(failures)}/{len(ips)} pod(s) failed to receive config")


def main() -> None:
    print("==> Building merged Kong config (base.yaml + MongoDB customers)")
    config = build_config()
    print("==> Pushing to Kong Admin API")
    push_config(config)
    print("Done.")


if __name__ == "__main__":
    main()
