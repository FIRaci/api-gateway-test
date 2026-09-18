#!/usr/bin/env bash
# Build and push the Customer Manager image (same flow as uni-analytic/build_path.sh).
#
# Usage: ./deploy.sh <env>
#   e.g. ./deploy.sh hust-prod
#   uses .env.production.hust-prod → temporarily .env.production.local for the Vite build
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")"

artifact="${1:-}"
env_file=".env.production.$artifact"
compose_file="docker-compose.path.yml"

if [[ -z "$artifact" ]]; then
  echo "Usage: ./deploy.sh <env>" >&2
  echo "  e.g. ./deploy.sh hust-prod" >&2
  echo >&2
  echo "Available:" >&2
  shopt -s nullglob
  for f in .env.production.*; do
    [[ "$f" == *.local ]] && continue
    echo "  ${f#.env.production.}" >&2
  done
  exit 1
fi

if [[ ! -f "$env_file" ]]; then
  echo "File $env_file not found" >&2
  exit 1
fi

echo "File $env_file found. Using $artifact environment..."

restore_env_file() {
  if [[ -f ".env.production.local" ]]; then
    mv ".env.production.local" "$env_file"
  fi
}

# Always put the env file back, even on build/push failure.
trap restore_env_file EXIT

mv "$env_file" ".env.production.local"

# Substitute $ARTIFACT in the compose image name (literal token, like uni-analytic).
if [[ "$OSTYPE" == darwin* ]]; then
  grep -q '\$ARTIFACT' "$compose_file" \
    && sed -i '' "s|\$ARTIFACT|$artifact|g" "$compose_file" \
    || exit 1

  if [[ "$(uname -m)" == 'arm64' ]]; then
    COMPOSE_DOCKER_CLI_BUILD=1 DOCKER_BUILDKIT=1 DOCKER_DEFAULT_PLATFORM=linux/amd64 \
      docker compose -f "$compose_file" build --no-cache
  else
    docker compose -f "$compose_file" build --no-cache
  fi

  docker compose -f "$compose_file" push
  sed -i '' "s|$artifact|\$ARTIFACT|g" "$compose_file"
  docker system prune -f
else
  grep -q '\$ARTIFACT' "$compose_file" \
    && sed -i "s|\$ARTIFACT|$artifact|g" "$compose_file" \
    || exit 1

  docker compose -f "$compose_file" build --no-cache
  docker compose -f "$compose_file" push
  sed -i "s|$artifact|\$ARTIFACT|g" "$compose_file"
  docker system prune -f
fi

echo
echo "Done. Pushed: 27.71.230.215:5000/uni-erp/apigateway/customer-manager-$artifact:latest"
