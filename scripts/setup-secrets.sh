#!/usr/bin/env bash
set -euo pipefail

# Interactive and file-driven secret loader for SST stages (dev / prod) and GitHub Actions.
# Compatible with macOS default bash 3.2+ and Linux bash.
#
# Usage:
#   ./scripts/setup-secrets.sh --stage dev
#   ./scripts/setup-secrets.sh --stage dev --file .env.sst.dev
#   ./scripts/setup-secrets.sh --stage prod --file .env.sst.prod
#   ./scripts/setup-secrets.sh --stage prod --file .env.sst.prod --skip-github

STAGE=""
ENV_FILE=""
SKIP_GITHUB="false"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --stage)
      STAGE="${2:-}"
      shift 2
      ;;
    --file)
      ENV_FILE="${2:-}"
      shift 2
      ;;
    --skip-github)
      SKIP_GITHUB="true"
      shift
      ;;
    -h|--help)
      sed -n '3,12p' "$0"
      exit 0
      ;;
    *)
      echo "Unknown argument: $1" >&2
      exit 1
      ;;
  esac
done

if [[ -z "$STAGE" ]]; then
  echo "Error: --stage <dev|prod> is required." >&2
  exit 1
fi

REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$REPO_ROOT"

if [[ -n "$ENV_FILE" && ! -f "$ENV_FILE" ]]; then
  echo "Error: file not found: $ENV_FILE" >&2
  exit 1
fi

if [[ -x "./scripts/sst.sh" ]]; then
  SST_CMD="./scripts/sst.sh"
elif [[ -x "./node_modules/.bin/sst" ]]; then
  SST_CMD="./node_modules/.bin/sst"
else
  SST_CMD="bunx sst"
fi

read_from_env_file() {
  local target_key="$1"
  [[ -z "$ENV_FILE" ]] && return 0
  python3 - "$ENV_FILE" "$target_key" <<'PY'
import sys

path, target = sys.argv[1], sys.argv[2]
with open(path, encoding="utf-8") as fh:
    for raw in fh:
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        k, v = line.split("=", 1)
        if k.strip() != target:
            continue
        v = v.strip()
        if len(v) >= 2 and v[0] == v[-1] and v[0] in ("'", '"'):
            v = v[1:-1]
        sys.stdout.write(v)
        break
PY
}

generate_urlsafe_secret() {
  python3 -c 'import secrets; print(secrets.token_urlsafe(48))'
}

generate_fernet_key() {
  if [[ -x "./backend/.venv/bin/python" ]]; then
    ./backend/.venv/bin/python -c 'from cryptography.fernet import Fernet; print(Fernet.generate_key().decode())'
  else
    python3 -c 'import base64, os; print(base64.urlsafe_b64encode(os.urandom(32)).decode())'
  fi
}

get_secret_value() {
  local env_key="$1"
  local auto_gen="${2:-none}"
  local val=""

  if [[ -n "$ENV_FILE" ]]; then
    val="$(read_from_env_file "$env_key")"
  else
    if [[ "$auto_gen" != "none" ]]; then
      read -r -s -p "Enter $env_key (leave blank to auto-generate): " val
      echo "" >&2
    else
      read -r -s -p "Enter $env_key: " val
      echo "" >&2
    fi
  fi

  if [[ -z "$val" ]]; then
    case "$auto_gen" in
      urlsafe)
        val="$(generate_urlsafe_secret)"
        echo "  -> Auto-generated $env_key" >&2
        ;;
      fernet)
        val="$(generate_fernet_key)"
        echo "  -> Auto-generated $env_key" >&2
        ;;
    esac
  fi

  printf '%s' "$val"
}

set_sst_secret() {
  local sst_name="$1"
  local env_key="$2"
  local auto_gen="${3:-none}"
  local val
  val="$(get_secret_value "$env_key" "$auto_gen")"
  if [[ -z "$val" ]]; then
    echo "Skipping $sst_name ($env_key is empty)"
    return 0
  fi
  if [[ "$env_key" == "DATABASE_URL" && "$STAGE" == "prod" ]]; then
    if [[ "$val" != postgresql+psycopg://* ]]; then
      echo "Error: DATABASE_URL must start with postgresql+psycopg://" >&2
      exit 1
    fi
    if [[ "$val" != *":6543/"* ]]; then
      echo "Warning: prod DATABASE_URL does not use port 6543 (Supabase Transaction Pooler)." >&2
    fi
  fi
  echo "Setting SST secret $sst_name (stage=$STAGE)..."
  $SST_CMD secret set "$sst_name" "$val" --stage "$STAGE" >/dev/null
}

echo "=== Configuring SST secrets for stage: $STAGE ==="

if [[ "$STAGE" != "dev" ]]; then
  set_sst_secret "DatabaseUrl" "DATABASE_URL"
fi

set_sst_secret "OpenaiApiKey" "OPENAI_API_KEY"
set_sst_secret "AnthropicApiKey" "ANTHROPIC_API_KEY"
set_sst_secret "FalApiKey" "FAL_API_KEY"
set_sst_secret "GoogleOauthClientSecret" "GOOGLE_OAUTH_CLIENT_SECRET"
set_sst_secret "JwtSecretKey" "JWT_SECRET_KEY" "urlsafe"
set_sst_secret "AuthSessionSecret" "AUTH_SESSION_SECRET" "urlsafe"
set_sst_secret "FernetEncryptionKey" "FERNET_ENCRYPTION_KEY" "fernet"
set_sst_secret "StripeSecretKey" "STRIPE_SECRET_KEY"
set_sst_secret "StripeWebhookSecret" "STRIPE_WEBHOOK_SECRET"

echo ""
echo "SST secret keys now configured for stage '$STAGE':"
$SST_CMD secret list --stage "$STAGE" | grep -v '^#' | cut -d= -f1 | sed 's/^/  - /'

if [[ "$STAGE" == "prod" && "$SKIP_GITHUB" != "true" ]]; then
  echo ""
  echo "=== Configuring GitHub Actions secrets ==="
  for gh_key in DIRECT_DATABASE_URL AWS_ROLE_ARN CLOUDFLARE_API_TOKEN; do
    val="$(get_secret_value "$gh_key")"
    if [[ -z "$val" ]]; then
      echo "Skipping GitHub secret $gh_key (empty)"
      continue
    fi
    if [[ "$gh_key" == "DIRECT_DATABASE_URL" && "$val" != postgresql+psycopg://* ]]; then
      echo "Error: DIRECT_DATABASE_URL must start with postgresql+psycopg://" >&2
      exit 1
    fi
    echo "Setting GitHub secret $gh_key..."
    printf '%s' "$val" | gh secret set "$gh_key"
  done
fi

echo ""
echo "Done."
