#!/usr/bin/env bash
set -euo pipefail

# Runs SST locally with short-term `aws login` credentials bridged for SST's Go CLI
# and loads gitignored `.env.sst.cf` (CLOUDFLARE_API_TOKEN) if present.

REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$REPO_ROOT"

if [[ -z "${AWS_ACCESS_KEY_ID:-}" ]] && command -v aws >/dev/null 2>&1; then
  if _aws_env="$(aws configure export-credentials --format env 2>/dev/null)"; then
    eval "$_aws_env"
    unset _aws_env
  fi
fi

if [[ -z "${CLOUDFLARE_API_TOKEN:-}" && -f "$REPO_ROOT/.env.sst.cf" ]]; then
  set -a
  # shellcheck disable=SC1091
  source "$REPO_ROOT/.env.sst.cf"
  set +a
fi

# Non-secret Cloudflare account ID so least-privilege zone-scoped API tokens
# do not require Account:Read permissions.
export CLOUDFLARE_DEFAULT_ACCOUNT_ID="${CLOUDFLARE_DEFAULT_ACCOUNT_ID:-298a344847ddeb091b5cedf46bc47611}"

# Point SST's local Python Live Lambda worker at backend/.venv (Python 3.12).
if [[ -d "$REPO_ROOT/backend/.venv" ]]; then
  ln -sfn backend/.venv "$REPO_ROOT/.venv"
  export VIRTUAL_ENV="$REPO_ROOT/backend/.venv"
  export UV_PROJECT="$REPO_ROOT/backend"
  export PATH="$REPO_ROOT/backend/.venv/bin:$PATH"
fi

exec "$REPO_ROOT/node_modules/.bin/sst" "$@"
