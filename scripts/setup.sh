#!/usr/bin/env bash
#
# Provision (or update) everything TCQ needs on Google Cloud, so that
# scripts/deploy.sh — run by the Deploy workflow in GitHub Actions, or locally
# — can ship any commit on main to it.
#
# Why this shape:
#
#   - **COS** is Google's container-optimised Linux distribution. It
#     has no package manager surface area, and ships with the Cloud
#     Logging integration enabled by default. It doesn't install updates
#     by default; docs/DEPLOYMENT.md says how to keep the VM patched.
#   - **Caddy** runs as a Docker container in front of TCQ and handles
#     HTTPS automatically — Let's Encrypt issuance, renewal, and
#     redirection from HTTP to HTTPS. Zero TLS config beyond the domain
#     name.
#   - **systemd** units (one per container) provide crash recovery via
#     `Restart=always`. If TCQ panics, systemd starts it back up; if
#     the VM reboots, both containers come back on boot.
#   - **Cloud Logging** picks up container stdout/stderr via the
#     `google-logging-enabled=true` instance metadata flag. No agent
#     install needed; the structured JSON logs the server already emits
#     show up as queryable LogEntry records the same way they did on
#     Cloud Run.
#   - **Secret Manager** holds the server's runtime environment (session
#     secret, OAuth credentials). The VM reads it with its own service
#     account at deploy time, so secrets never pass through GitHub.
#   - **Workload Identity Federation** lets the Deploy workflow act as a
#     narrowly scoped `tcq-deployer` service account without any stored
#     key, and only from that workflow on main.
#
# The script is interactive and idempotent. On first run, or any time a
# required field is missing from .env.production, it walks the user through
# setup:
#
#   - installs gcloud (via Homebrew or the official tarball) if missing,
#   - prompts for GCP project ID, region/zone, VM name, custom domain,
#     admin usernames, the GitHub repository that deploys, a budget, and an
#     email address for alerts,
#   - creates the project, links a billing account (chosen from a menu),
#   - enables APIs, creates the Firestore database, service accounts,
#     Artifact Registry repo, static external IP, and firewall rules,
#   - provisions the VM with cloud-init that installs the systemd units,
#     or brings an existing VM's units and Caddyfile up to date,
#   - sets up the deployer service account and Workload Identity Federation,
#   - creates a budget alert, and alerts for when the site is down or its
#     server logs an error,
#   - prints OAuth app registration instructions and collects credentials,
#   - offers to report errors in people's browsers to Sentry,
#   - uploads the runtime environment to Secret Manager,
#   - checks the GitHub settings the Deploy workflow relies on (read-only;
#     anything missing is printed as instructions to follow in the web UI).
#
# .env.production is where settings are edited: re-running this script after
# editing it is how changes reach Secret Manager, GitHub, and the VM. Re-runs
# with a fully populated file skip every prompt. Before replacing a deployed
# configuration that differs from the file, the script lists the settings that
# differ (names only) and asks.
#
# On a machine without .env.production (a fresh clone, or after losing it),
# the script restores it from the running deployment instead of prompting:
# deploy settings from GitHub's DEPLOY_CONFIG variable, the server's settings
# and secrets from Secret Manager, the budget amount from the budget, and the
# address for alerts from their notification channel.
#
# Declining an OAuth provider's prompt writes its CLIENT_ID/CLIENT_SECRET as
# empty lines, recording the decision so later runs treat the provider as
# deliberately disabled and don't prompt again (delete the empty lines to be
# re-prompted) — only providers whose keys are absent entirely are still asked
# about. That decision is the one thing a restore can't recover, so a restored
# setup asks about declined providers again.
#
# Fields read from .env.production:
#
#   Required (prompted if missing):
#     GCP_PROJECT_ID, GCP_REGION, GCP_ZONE, GCP_SERVICE_ACCOUNT, VM_NAME,
#     SESSION_SECRET, STORE, CUSTOM_DOMAIN, DEPLOY_GITHUB_REPO
#
#   Optional (prompted if missing; an empty value records "none"):
#     ADMIN_USERNAMES, BUDGET_MONTHLY_AMOUNT, ALERT_EMAIL, SENTRY_DSN
#
#   Optional:
#     FIRESTORE_DATABASE_ID, GITHUB_CLIENT_ID, GITHUB_CLIENT_SECRET,
#     ORCID_CLIENT_ID, ORCID_CLIENT_SECRET, ORCID_BASE_URL,
#     DISCORD_CLIENT_ID, DISCORD_CLIENT_SECRET,
#     GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET,
#     MICROSOFT_CLIENT_ID, MICROSOFT_CLIENT_SECRET, MICROSOFT_TENANT,
#     OAUTH_CALLBACK_BASE_URL
#
# Usage:
#   ./scripts/setup.sh
#

set -euo pipefail

# shellcheck source-path=SCRIPTDIR source=lib/common.sh
source "$(dirname "$0")/lib/common.sh"

# Names of the resources that let GitHub Actions deploy. See
# ensure_workload_identity for how they fit together.
DEPLOYER_SA_NAME=tcq-deployer
WIF_POOL=github
WIF_PROVIDER=tcq-deploy

# Run a `gcloud … add-iam-policy-binding` command (given in full), showing
# only its errors. A service account created moments earlier can take a
# minute to become usable in IAM policies; until then, granting it a role (or
# granting a role on it) fails saying it doesn't exist. That failure is
# retried for up to 80 seconds; any other fails at once.
add_binding() {
  local err attempt
  for attempt in 1 2 3 4 5 6 7 8 9; do
    if err="$("$@" 2>&1 >/dev/null)"; then
      return 0
    fi
    if [ "$attempt" -eq 9 ] \
       || [[ "$err" != *[Ss]ervice\ account* ]] \
       || [[ "$err" != *"does not exist"* && "$err" != *NOT_FOUND* ]]; then
      printf '%s\n' "$err" >&2
      return 1
    fi
    if [ "$attempt" -eq 1 ]; then
      echo "Waiting for a new service account to become usable in IAM..."
    fi
    sleep 10
  done
}

# Percent-encode a string for safe use in a URL query component.
url_encode() {
  local s="$1" i c out=""
  for ((i = 0; i < ${#s}; i++)); do
    c="${s:i:1}"
    case "$c" in
      [a-zA-Z0-9.~_-]) out+="$c" ;;
      *) out+="$(printf '%%%02X' "'$c")" ;;
    esac
  done
  printf '%s' "$out"
}

# The GitHub CLI is used only for reads: looking up the repository's numeric
# IDs and checking the settings the Deploy workflow relies on. A read-only
# token is enough, and nothing here ever changes GitHub settings.
ensure_gh() {
  if ! command -v gh >/dev/null 2>&1; then
    die "The GitHub CLI (gh) is required: https://cli.github.com" \
      "A token with read-only access to the repository is enough."
  fi
  if ! gh auth status >/dev/null 2>&1 </dev/null; then
    die "gh isn't signed in. Run 'gh auth login' (read-only access is enough)," \
      "then re-run $SCRIPT_CMD."
  fi
}

# ---------------------------------------------------------------------------
# Config collection: prompt for anything missing from .env.production
# ---------------------------------------------------------------------------

ensure_project_id() {
  if [ -z "${GCP_PROJECT_ID:-}" ]; then
    echo ""
    echo "GCP project setup"
    echo "-----------------"
    GCP_PROJECT_ID="$(prompt_with_default "GCP project ID (globally unique, lowercase letters/digits/hyphens)")"
    upsert_env GCP_PROJECT_ID "$GCP_PROJECT_ID"
  fi
}

ensure_region() {
  if [ -z "${GCP_REGION:-}" ]; then
    # Compute Engine's e2-micro is only always free in us-east1, us-central1,
    # and us-west1. Firestore goes in the same region, to be near it.
    GCP_REGION="$(prompt_with_default "GCP region" "us-central1")"
    upsert_env GCP_REGION "$GCP_REGION"
  fi
}

ensure_zone() {
  if [ -z "${GCP_ZONE:-}" ]; then
    # Default to zone -a in the region; users can override if quota dictates.
    GCP_ZONE="$(prompt_with_default "GCP zone" "${GCP_REGION}-a")"
    upsert_env GCP_ZONE "$GCP_ZONE"
  fi
}

ensure_vm_name() {
  if [ -z "${VM_NAME:-}" ]; then
    VM_NAME="$(prompt_with_default "VM name" "tcq")"
    upsert_env VM_NAME "$VM_NAME"
  fi
}

ensure_service_account_email() {
  if [ -z "${GCP_SERVICE_ACCOUNT:-}" ]; then
    GCP_SERVICE_ACCOUNT="tcq-vm@${GCP_PROJECT_ID}.iam.gserviceaccount.com"
    upsert_env GCP_SERVICE_ACCOUNT "$GCP_SERVICE_ACCOUNT"
  fi
}

ensure_session_secret() {
  if [ -z "${SESSION_SECRET:-}" ]; then
    SESSION_SECRET="$(head -c 32 /dev/urandom | base64 | tr -d '=/+' | head -c 40)"
    upsert_env SESSION_SECRET "$SESSION_SECRET"
  fi
}

ensure_store() {
  if [ -z "${STORE:-}" ]; then
    STORE=firestore
    upsert_env STORE firestore
  fi
}

# A blank answer is recorded as an empty value, so it isn't asked again.
ensure_admin_usernames() {
  if ! env_has_key ADMIN_USERNAMES; then
    read -r -p "GitHub usernames to grant admin access (comma-separated, blank for none): " ADMIN_USERNAMES
    upsert_env ADMIN_USERNAMES "$ADMIN_USERNAMES"
  fi
}

# Domain is required for Caddy to issue a Let's Encrypt cert. Without
# one, the VM only serves plaintext HTTP, which browsers refuse to use
# for cookie-bearing sessions. Refusing to proceed without a domain
# avoids a half-deployed, broken-auth state.
ensure_custom_domain() {
  if [ -z "${CUSTOM_DOMAIN:-}" ]; then
    echo ""
    echo "Custom domain is required."
    echo "Caddy uses it to obtain a Let's Encrypt TLS certificate; the"
    echo "service can't work without one. After this script provisions"
    echo "the VM and prints its external IP, point an A record at that IP"
    echo "and let DNS propagate before Caddy will be able to issue."
    echo ""
    CUSTOM_DOMAIN="$(prompt_with_default "Domain (e.g. tcq.example.org)")"
    upsert_env CUSTOM_DOMAIN "$CUSTOM_DOMAIN"
  fi
}

# The repository whose Deploy workflow may deploy to this project. Its
# numeric IDs (which, unlike its name, survive renames and can't be reused by
# someone else) go into the Workload Identity Federation condition.
ensure_github_repo() {
  if [ -z "${DEPLOY_GITHUB_REPO:-}" ]; then
    local origin default=""
    origin="$(git -C "$PROJECT_ROOT" remote get-url origin 2>/dev/null || true)"
    if [[ "$origin" =~ github\.com[:/]([^/]+/[^/]+)$ ]]; then
      default="${BASH_REMATCH[1]%.git}"
    fi
    echo ""
    echo "Deploys run from GitHub Actions. Only the Deploy workflow on the main"
    echo "branch of this repository will be allowed to deploy to this project."
    DEPLOY_GITHUB_REPO="$(prompt_with_default "GitHub repository (owner/name)" "$default")"
  fi
  local info
  info="$(gh api "repos/$DEPLOY_GITHUB_REPO" \
            --jq '[.full_name, (.id | tostring), (.owner.id | tostring)] | @tsv' \
            </dev/null)" \
    || die "Couldn't look up $DEPLOY_GITHUB_REPO on GitHub; check the name and 'gh auth status'."
  # Store the canonical spelling: the federation condition compares it
  # case-sensitively against the workflow_ref claim.
  IFS=$'\t' read -r DEPLOY_GITHUB_REPO GITHUB_REPO_ID GITHUB_OWNER_ID <<<"$info"
  upsert_env DEPLOY_GITHUB_REPO "$DEPLOY_GITHUB_REPO"
}

# ---------------------------------------------------------------------------
# Restoring .env.production from the running deployment
# ---------------------------------------------------------------------------
#
# .env.production is the only place settings are edited, but everything in it
# also lives in the deployment itself: the deploy settings in GitHub's
# DEPLOY_CONFIG variable, the server's settings and secrets in the tcq-env
# secret, and the budget in the budget. On a machine without the file (a
# fresh clone, or after losing it), these steps fill it back in from there
# instead of prompting — and, above all, instead of generating a new session
# secret, which would sign everyone out. Values already in the file are never
# overwritten.

# Fill in the deploy settings from DEPLOY_CONFIG, if this token can read it.
restore_deploy_config() {
  if [ -n "${GCP_PROJECT_ID:-}" ]; then
    return 0
  fi
  local config
  config="$(gh variable get DEPLOY_CONFIG --env production --repo "$DEPLOY_GITHUB_REPO" \
              2>/dev/null </dev/null | tr -d '\r')" || return 0
  config="$(grep -E "^($(tr -s ' ' '|' <<<"$DEPLOY_ENV_KEYS"))=" <<<"$config" || true)"
  if [ -z "$config" ]; then
    return 0
  fi
  echo ""
  echo "Found these settings in $DEPLOY_GITHUB_REPO's DEPLOY_CONFIG variable:"
  local line key
  while IFS= read -r line; do
    echo "  $line"
  done <<<"$config"
  confirm "Use them?" y || return 0
  while IFS= read -r line; do
    key="${line%%=*}"
    if ! env_has_key "$key"; then
      printf -v "$key" '%s' "${line#*=}"
      upsert_env "$key" "${!key}"
    fi
  done <<<"$config"
}

# Fill in the server's settings from the latest version of the tcq-env secret.
# Runs before anything would generate a session secret. Values are written
# straight into .env.production and never printed.
restore_runtime_env() {
  if [ -n "${SESSION_SECRET:-}" ] \
     || ! gcloud_exists secrets describe "$ENV_SECRET_NAME" --project="$GCP_PROJECT_ID"; then
    return 0
  fi
  local any
  any="$(gcloud secrets versions list "$ENV_SECRET_NAME" \
           --project="$GCP_PROJECT_ID" \
           --filter='state=ENABLED' \
           --limit=1 \
           --format='value(name)' </dev/null)"
  if [ -z "$any" ]; then
    return 0
  fi

  # The secret exists and has a version, so this deployment has a session
  # secret. Failing to read it must stop setup rather than fall through to
  # generating a new one.
  local content
  content="$(gcloud secrets versions access latest \
               --secret="$ENV_SECRET_NAME" \
               --project="$GCP_PROJECT_ID" </dev/null)" \
    || die "Couldn't read $ENV_SECRET_NAME to restore .env.production; stopping rather" \
      "than generate a new session secret, which would sign everyone out."

  # Only the server's own settings are taken, so nothing in the secret can set
  # one of this script's variables.
  local line key restored=0
  while IFS= read -r line; do
    key="${line%%=*}"
    if in_list "$key" "$RUNTIME_ENV_KEYS" && ! env_has_key "$key"; then
      printf -v "$key" '%s' "${line#*=}"
      upsert_env "$key" "${!key}"
      restored=$((restored + 1))
    fi
  done <<<"$content"
  echo "Restored $restored settings from $ENV_SECRET_NAME into .env.production (values not shown)."
}

# ---------------------------------------------------------------------------
# GCP provisioning (idempotent)
# ---------------------------------------------------------------------------

ensure_project_exists() {
  if ! gcloud_exists projects describe "$GCP_PROJECT_ID"; then
    echo "Creating GCP project $GCP_PROJECT_ID..."
    gcloud projects create "$GCP_PROJECT_ID" --name=TCQ
  fi
  gcloud config set project "$GCP_PROJECT_ID" >/dev/null
}

ensure_billing_linked() {
  # Deliberately tolerant of failure, unlike the queries below: on a
  # just-created project the Billing API may not answer yet, and an empty
  # result correctly falls through to the account-selection menu.
  local status
  status="$(gcloud billing projects describe "$GCP_PROJECT_ID" --format='value(billingEnabled)' 2>/dev/null || echo "")"
  if [ "$status" = "True" ]; then
    return 0
  fi

  echo ""
  echo "Project $GCP_PROJECT_ID is not linked to a billing account."
  echo "Compute Engine, Artifact Registry, and Firestore all require one,"
  echo "even though TCQ on an e2-micro fits comfortably inside the"
  echo "always-free tier (744 hours/month per region)."
  echo ""

  # `2>/dev/null || true` here would be a lie: any failure yields an empty list,
  # and the script would then assert the one thing it cannot know — that the
  # user has no billing accounts. Keep the failure and the empty-result cases
  # apart, and let stderr through so gcloud explains itself.
  local accounts accounts_status=0
  accounts="$(gcloud billing accounts list --filter=open=true --format='value(name,displayName)')" || accounts_status=$?
  if [ "$accounts_status" -ne 0 ]; then
    echo "Could not list billing accounts (gcloud exited $accounts_status)." >&2
    exit 1
  fi
  if [ -z "$accounts" ]; then
    echo "No open billing accounts found on your gcloud account." >&2
    echo "Create one at https://console.cloud.google.com/billing, then re-run." >&2
    exit 1
  fi

  local ids=() displays=() i=1
  while IFS=$'\t' read -r id display; do
    [ -z "$id" ] && continue
    ids+=("$id")
    displays+=("$display")
    echo "  $i) $display ($id)"
    i=$((i + 1))
  done <<<"$accounts"

  local choice idx
  while :; do
    read -r -p "Select billing account [1-${#ids[@]}]: " choice
    if [[ "$choice" =~ ^[0-9]+$ ]]; then
      idx=$((choice - 1))
      if [ "$idx" -ge 0 ] && [ "$idx" -lt "${#ids[@]}" ]; then
        break
      fi
    fi
    echo "  not a valid selection; try again"
  done

  echo "Linking billing account ${ids[$idx]}..."
  gcloud billing projects link "$GCP_PROJECT_ID" --billing-account="${ids[$idx]}"
}

ensure_apis() {
  # `compute` for the VM, `firestore` for state, `artifactregistry` for the
  # image, `logging` and `monitoring` for the COS-built-in agents to write
  # logs and metrics to Cloud Logging / Monitoring without manual install.
  # `secretmanager` holds the runtime environment. `iam`, `iamcredentials`,
  # and `sts` let GitHub Actions exchange its OIDC token for the deployer
  # service account; `oslogin` lets that account SSH to the VM.
  # `billingbudgets` is for the budget alert; the email alerts use `monitoring`.
  local needed=(
    compute.googleapis.com
    firestore.googleapis.com
    artifactregistry.googleapis.com
    logging.googleapis.com
    monitoring.googleapis.com
    secretmanager.googleapis.com
    iam.googleapis.com
    iamcredentials.googleapis.com
    sts.googleapis.com
    oslogin.googleapis.com
    billingbudgets.googleapis.com
  )
  # A masked failure here reads as "nothing is enabled", which silently turns
  # this into a blind re-enable of every API on every run — and hides whatever
  # actually went wrong. Fail loudly instead.
  local enabled enabled_status=0
  enabled="$(gcloud services list --enabled --project="$GCP_PROJECT_ID" --format='value(config.name)')" || enabled_status=$?
  if [ "$enabled_status" -ne 0 ]; then
    echo "Could not list enabled APIs for $GCP_PROJECT_ID (gcloud exited $enabled_status)." >&2
    exit 1
  fi
  local to_enable=() api
  for api in "${needed[@]}"; do
    if ! grep -qx "$api" <<<"$enabled"; then
      to_enable+=("$api")
    fi
  done
  if [ ${#to_enable[@]} -gt 0 ]; then
    echo "Enabling APIs: ${to_enable[*]}..."
    gcloud services enable --project="$GCP_PROJECT_ID" "${to_enable[@]}"
  fi
}

ensure_firestore() {
  local db_id="${FIRESTORE_DATABASE_ID:-(default)}"
  if gcloud_exists firestore databases describe \
       --database="$db_id" \
       --project="$GCP_PROJECT_ID"; then
    return 0
  fi
  echo "Creating Firestore database '$db_id' in $GCP_REGION..."
  if [ "$db_id" = "(default)" ]; then
    gcloud firestore databases create \
      --location="$GCP_REGION" \
      --project="$GCP_PROJECT_ID"
  else
    gcloud firestore databases create \
      --location="$GCP_REGION" \
      --database="$db_id" \
      --project="$GCP_PROJECT_ID"
  fi
}

ensure_session_ttl_policy() {
  local db_id="${FIRESTORE_DATABASE_ID:-(default)}"
  echo "Ensuring Firestore TTL policy on sessions.expireAt..."
  gcloud firestore fields ttls update expireAt \
    --collection-group=sessions \
    --database="$db_id" \
    --project="$GCP_PROJECT_ID" \
    --enable-ttl --quiet >/dev/null
}

ensure_service_account() {
  if ! gcloud_exists iam service-accounts describe "$GCP_SERVICE_ACCOUNT" \
         --project="$GCP_PROJECT_ID"; then
    echo "Creating service account tcq-vm..."
    gcloud iam service-accounts create tcq-vm \
      --display-name="TCQ VM" \
      --project="$GCP_PROJECT_ID"
  fi
  # Roles the VM's service account needs:
  #   - datastore.user            → Firestore reads/writes
  #   - artifactregistry.reader   → docker pull from AR
  #   - logging.logWriter         → COS forwarding container stdout to Cloud Logging
  #   - monitoring.metricWriter   → COS forwarding metrics to Cloud Monitoring
  # (It can also read the tcq-env secret; see ensure_env_secret.)
  # All idempotent — re-applying a present binding is a no-op.
  local role
  for role in \
      roles/datastore.user \
      roles/artifactregistry.reader \
      roles/logging.logWriter \
      roles/monitoring.metricWriter; do
    add_binding gcloud projects add-iam-policy-binding "$GCP_PROJECT_ID" \
      --member="serviceAccount:$GCP_SERVICE_ACCOUNT" \
      --role="$role" \
      --condition=None
  done
  # The deploying user needs to be able to attach the service account
  # to a VM (the 'iam.serviceAccountUser' role on the project).
  add_binding gcloud projects add-iam-policy-binding "$GCP_PROJECT_ID" \
    --member="user:$ACTIVE_ACCOUNT" \
    --role="roles/iam.serviceAccountUser" \
    --condition=None
}

ensure_artifact_registry() {
  if ! gcloud_exists artifacts repositories describe "$ARTIFACT_REPO" \
         --location="$GCP_REGION" \
         --project="$GCP_PROJECT_ID"; then
    echo "Creating Artifact Registry repository '$ARTIFACT_REPO' in $GCP_REGION..."
    gcloud artifacts repositories create "$ARTIFACT_REPO" \
      --repository-format=docker \
      --location="$GCP_REGION" \
      --project="$GCP_PROJECT_ID"
  fi
}

# Every deployed commit leaves an image tagged with its SHA, which is what
# makes a rollback instant. Keep the 10 newest and whatever `latest` names
# (the image the VM runs), and delete the rest once they're 30 days old, so
# storage stays inside the free tier. Rolling back further than that still
# works: deploy.sh rebuilds an image that's no longer there.
ensure_registry_cleanup_policy() {
  local policy_file
  policy_file="$(mktemp -t tcq-cleanup.XXXXXX)"
  cat > "$policy_file" <<'EOF'
[
  {
    "name": "keep-deployed",
    "action": {"type": "Keep"},
    "condition": {"tagState": "tagged", "tagPrefixes": ["latest"]}
  },
  {
    "name": "keep-recent",
    "action": {"type": "Keep"},
    "mostRecentVersions": {"keepCount": 10}
  },
  {
    "name": "delete-old",
    "action": {"type": "Delete"},
    "condition": {"tagState": "any", "olderThan": "30d"}
  }
]
EOF
  gcloud artifacts repositories set-cleanup-policies "$ARTIFACT_REPO" \
    --location="$GCP_REGION" \
    --project="$GCP_PROJECT_ID" \
    --policy="$policy_file" \
    --no-dry-run \
    >/dev/null
  rm -f "$policy_file"
}

# A static external IP keeps the VM's address stable across stops/starts —
# important because the user's DNS A record points at it. The IP is free
# while attached to a running VM.
ensure_static_ip() {
  STATIC_IP_NAME="${VM_NAME}-ip"
  if ! gcloud_exists compute addresses describe "$STATIC_IP_NAME" \
         --region="$GCP_REGION" \
         --project="$GCP_PROJECT_ID"; then
    echo "Reserving static external IP $STATIC_IP_NAME..."
    gcloud compute addresses create "$STATIC_IP_NAME" \
      --region="$GCP_REGION" \
      --project="$GCP_PROJECT_ID" \
      >/dev/null
  fi
  STATIC_IP="$(gcloud compute addresses describe "$STATIC_IP_NAME" \
    --region="$GCP_REGION" \
    --project="$GCP_PROJECT_ID" \
    --format='value(address)')"
}

# Open 80 (Let's Encrypt HTTP-01 validation + redirect) and 443 (HTTPS)
# only on VMs tagged `tcq-server`. The VM is created with that tag below.
ensure_firewall_rules() {
  local rule="tcq-allow-http-https"
  if ! gcloud_exists compute firewall-rules describe "$rule" \
         --project="$GCP_PROJECT_ID"; then
    echo "Creating firewall rule $rule..."
    gcloud compute firewall-rules create "$rule" \
      --project="$GCP_PROJECT_ID" \
      --direction=INGRESS \
      --action=ALLOW \
      --rules=tcp:80,tcp:443 \
      --source-ranges=0.0.0.0/0 \
      --target-tags=tcq-server \
      >/dev/null
  fi
}

# ---------------------------------------------------------------------------
# The VM: systemd units, Caddyfile, cloud-init
# ---------------------------------------------------------------------------

# The systemd unit that runs the TCQ container. Its env file is written by
# deploy.sh, so until the first deploy the unit fails and is retried every
# 5 s — harmless, and it starts cleanly as soon as there's an image and env.
tcq_unit() {
  local image_url="$1"
  cat <<EOF
[Unit]
Description=TCQ application container
Wants=gcr-online.target docker.socket network-online.target
After=gcr-online.target docker.socket network-online.target
StartLimitIntervalSec=0

[Service]
Environment=HOME=/var/lib/tcq
# Authenticate Docker to Artifact Registry on every start so a
# rotated host key or token doesn't wedge the container forever.
ExecStartPre=/usr/bin/docker-credential-gcr configure-docker --registries=${GCP_REGION}-docker.pkg.dev
ExecStartPre=-/usr/bin/docker stop tcq
ExecStartPre=-/usr/bin/docker rm tcq
ExecStart=/usr/bin/docker run --rm --name=tcq \\
  --network=host \\
  --env-file=${VM_ENV_FILE} \\
  ${image_url}
Restart=always
RestartSec=5
TimeoutStartSec=300

[Install]
WantedBy=multi-user.target
EOF
}

caddyfile() {
  cat <<EOF
{
  # Name each entry's message and severity as Cloud Logging does, or it would
  # have no severity there, and searches for errors would miss Caddy's.
  log {
    format filter {
      # What a sign-in provider sends somebody back with stands for their
      # account until it is used. The server leaves it out of its own log too.
      request>uri query {
        replace code REDACTED
        replace state REDACTED
      }
      wrap json {
        message_key message
        level_key severity
        level_format upper
      }
    }
  }
}

# Caddy auto-issues and renews a Let's Encrypt cert for this name as
# long as DNS resolves to this VM and ports 80/443 are reachable.
${CUSTOM_DOMAIN} {
  # The server leaves compression to Caddy. This covers text, such as the
  # app's scripts and the API's answers, but not PNGs or WebSockets.
  encode zstd gzip
  reverse_proxy 127.0.0.1:3000
}
EOF
}

# Cloud-init user-data. COS supports cloud-init's `write_files` and `runcmd`
# directives. The generated config:
#
#   1. Writes /etc/systemd/system/tcq.service      — runs the TCQ container
#   2. Writes /etc/systemd/system/caddy.service    — runs Caddy in front
#   3. Writes /etc/systemd/system/tcq-firewall.service — opens 80/443 on the
#      COS host firewall each boot (the VPC rule alone isn't enough)
#   4. Writes /etc/caddy/Caddyfile                  — domain → 127.0.0.1:3000
#   5. Enables and starts the units on boot
#
# It deliberately contains no secrets: instance metadata is readable by
# anyone with compute.instances.get on the project and by any process on the
# VM. The server's env file is written by deploy.sh from Secret Manager.
#
# `Restart=always` on each service handles crash recovery; both units
# come back automatically when the VM reboots.
generate_cloud_init() {
  local image_url="$1"

  cat <<EOF
#cloud-config

# COS forwards stdout/stderr from containers it manages to Cloud Logging
# automatically when the instance has logging enabled in metadata, which
# we set on \`gcloud compute instances create\`. Both container units
# below run their containers in the foreground (\`docker run --rm\`),
# which is what triggers that capture path.

write_files:
- path: /etc/systemd/system/tcq.service
  permissions: 0644
  owner: root
  content: |
$(tcq_unit "$image_url" | sed 's/^/    /')

- path: /etc/systemd/system/caddy.service
  permissions: 0644
  owner: root
  content: |
    [Unit]
    Description=Caddy reverse proxy with automatic HTTPS
    Wants=gcr-online.target docker.socket network-online.target tcq.service
    After=gcr-online.target docker.socket network-online.target tcq.service
    StartLimitIntervalSec=0

    [Service]
    ExecStartPre=-/usr/bin/docker stop caddy
    ExecStartPre=-/usr/bin/docker rm caddy
    ExecStart=/usr/bin/docker run --rm --name=caddy \\
      --network=host \\
      -v /var/lib/caddy/data:/data \\
      -v /var/lib/caddy/config:/config \\
      -v /etc/caddy/Caddyfile:/etc/caddy/Caddyfile:ro \\
      caddy:2-alpine
    Restart=always
    RestartSec=5

    [Install]
    WantedBy=multi-user.target

# COS ships a locked-down host firewall (iptables INPUT defaults to deny,
# permitting only SSH/ICMP/established) on top of the VPC firewall rule. The
# VPC rule alone isn't enough — without this the host drops inbound 80/443 and
# Caddy can never complete the ACME challenge. Re-applied on every boot because
# runtime iptables rules don't survive a reboot.
- path: /etc/systemd/system/tcq-firewall.service
  permissions: 0644
  owner: root
  content: |
    [Unit]
    Description=Open host firewall for HTTP/HTTPS (COS defaults to deny)
    After=network-online.target
    Wants=network-online.target
    Before=caddy.service

    [Service]
    Type=oneshot
    RemainAfterExit=yes
    # -C checks for an existing rule so re-runs within a boot stay idempotent.
    ExecStart=/bin/sh -c 'iptables -C INPUT -p tcp -m multiport --dports 80,443 -j ACCEPT 2>/dev/null || iptables -I INPUT 1 -p tcp -m multiport --dports 80,443 -j ACCEPT'

    [Install]
    WantedBy=multi-user.target

- path: /etc/caddy/Caddyfile
  permissions: 0644
  owner: root
  content: |
$(caddyfile | sed 's/^/    /')

runcmd:
- mkdir -p /var/lib/tcq /var/lib/caddy/data /var/lib/caddy/config
- systemctl daemon-reload
- systemctl enable --now tcq-firewall.service
- systemctl enable --now tcq.service
- systemctl enable --now caddy.service
EOF
}

# Instance metadata every TCQ VM carries:
#   - google-logging-enabled / google-monitoring-enabled activate the
#     COS-built-in forwarding of container output and metrics.
#   - enable-oslogin makes SSH access an IAM decision, which is how the
#     deployer service account gets in without any stored key.
#   - enable-guest-attributes lets the guest agent publish the VM's SSH host
#     keys, which gcloud then checks instead of trusting the first connection.
VM_METADATA=google-logging-enabled=true,google-monitoring-enabled=true,enable-oslogin=TRUE,enable-guest-attributes=TRUE

# Provision the VM if it doesn't exist. e2-micro is the always-free tier
# instance type (enough hours for 1 to run all month). It starts on the newest
# image of Container-Optimized OS (`cos-stable`), and stays on it.
ensure_vm() {
  VM_CREATED=0
  if gcloud_exists compute instances describe "$VM_NAME" \
       --zone="$GCP_ZONE" \
       --project="$GCP_PROJECT_ID"; then
    echo "VM $VM_NAME already exists in $GCP_ZONE — skipping provisioning."
    return 0
  fi

  echo ""
  echo "Provisioning VM $VM_NAME in $GCP_ZONE (this takes a minute or two)..."
  local cloud_init_file
  cloud_init_file="$(mktemp -t tcq-cloud-init.XXXXXX)"
  generate_cloud_init "$(image_repo):latest" > "$cloud_init_file"

  gcloud compute instances create "$VM_NAME" \
    --project="$GCP_PROJECT_ID" \
    --zone="$GCP_ZONE" \
    --machine-type=e2-micro \
    --image-family=cos-stable \
    --image-project=cos-cloud \
    --boot-disk-size=30GB \
    --boot-disk-type=pd-standard \
    --service-account="$GCP_SERVICE_ACCOUNT" \
    --scopes=cloud-platform \
    --address="$STATIC_IP" \
    --tags=tcq-server \
    --metadata="$VM_METADATA" \
    --metadata-from-file=user-data="$cloud_init_file" \
    >/dev/null

  rm -f "$cloud_init_file"
  VM_CREATED=1

  echo ""
  echo "VM provisioned with external IP $STATIC_IP."
  echo ""
  echo "Before TLS will work, point an A record at this address:"
  echo "  $CUSTOM_DOMAIN  →  $STATIC_IP"
  echo ""
  echo "Caddy retries Let's Encrypt issuance until DNS resolves, so the"
  echo "VM can be created and DNS configured in either order; HTTPS will"
  echo "start working once both are in place. TCQ itself starts with the"
  echo "first deploy."
}

# Bring a VM that already existed up to date with the configuration above.
# A VM created by this run already matches, so this only runs for existing
# ones. Each step is a no-op when nothing has changed:
#
#   - Instance metadata, including the cloud-init user-data, is replaced so
#     any future re-run of cloud-init writes the current units (and, for VMs
#     created before secrets moved to Secret Manager, so the metadata no
#     longer contains them).
#   - Over SSH, the live tcq.service and Caddyfile are rewritten if they
#     differ. A changed Caddyfile (for example after a CUSTOM_DOMAIN change)
#     restarts Caddy, which then obtains a certificate for the new name; a
#     changed tcq.service takes effect at the next deploy.
#   - A VM from before the env file moved to /var/lib has its current env
#     carried across, so a restart before the next deploy still works.
ensure_vm_config() {
  [ "$VM_CREATED" -eq 1 ] && return 0

  local cloud_init_file
  cloud_init_file="$(mktemp -t tcq-cloud-init.XXXXXX)"
  generate_cloud_init "$(image_repo):latest" > "$cloud_init_file"
  echo "Updating $VM_NAME's metadata..."
  gcloud compute instances add-metadata "$VM_NAME" \
    --zone="$GCP_ZONE" \
    --project="$GCP_PROJECT_ID" \
    --metadata="$VM_METADATA" \
    --metadata-from-file=user-data="$cloud_init_file" \
    >/dev/null
  rm -f "$cloud_init_file"

  # The unit and Caddyfile travel as base64 arguments (they are small and
  # contain no secrets) because stdin carries the script itself.
  local unit_b64 caddyfile_b64
  unit_b64="$(tcq_unit "$(image_repo):latest" | base64 | tr -d '\n')"
  caddyfile_b64="$(caddyfile | base64 | tr -d '\n')"

  wait_for_ssh
  echo "Checking $VM_NAME's systemd unit and Caddyfile..."
  # The body is wrapped in a function so bash reads all of it before running
  # any of it; otherwise a command that reads stdin could swallow the rest of
  # the script.
  vm_ssh --command="bash -s -- $(printf '%q ' "$VM_ENV_FILE" "$unit_b64" "$caddyfile_b64")" \
    <<'REMOTE'
main() {
  set -euo pipefail
  local env_file="$1" unit caddyfile
  unit="$(printf '%s' "$2" | base64 -d)"
  caddyfile="$(printf '%s' "$3" | base64 -d)"

  sudo mkdir -p "$(dirname "$env_file")"
  if ! sudo test -f "$env_file" && sudo test -f /etc/tcq/env; then
    sudo install -m 0600 /etc/tcq/env "$env_file"
    echo "Moved the server env to $env_file."
  fi

  if [ "$(sudo cat /etc/systemd/system/tcq.service 2>/dev/null)" != "$unit" ]; then
    printf '%s\n' "$unit" | sudo tee /etc/systemd/system/tcq.service >/dev/null
    sudo systemctl daemon-reload
    echo "Updated tcq.service; it takes effect at the next deploy."
  fi
  sudo rm -f /etc/tcq/env

  if [ "$(sudo cat /etc/caddy/Caddyfile 2>/dev/null)" != "$caddyfile" ]; then
    printf '%s\n' "$caddyfile" | sudo tee /etc/caddy/Caddyfile >/dev/null
    sudo systemctl restart caddy.service
    echo "Updated the Caddyfile and restarted Caddy."
  fi
}
main "$@"
REMOTE
}

# ---------------------------------------------------------------------------
# Deploy access: the deployer service account and Workload Identity Federation
# ---------------------------------------------------------------------------

# The identity the Deploy workflow acts as. Every grant is scoped to the one
# resource it needs, so this account can ship a new image to this VM and
# nothing else: it can't create resources, change IAM, or read secret values.
ensure_deployer_service_account() {
  DEPLOYER_SA="${DEPLOYER_SA_NAME}@${GCP_PROJECT_ID}.iam.gserviceaccount.com"
  if ! gcloud_exists iam service-accounts describe "$DEPLOYER_SA" \
         --project="$GCP_PROJECT_ID"; then
    echo "Creating service account $DEPLOYER_SA_NAME..."
    gcloud iam service-accounts create "$DEPLOYER_SA_NAME" \
      --display-name="TCQ deployer (GitHub Actions)" \
      --project="$GCP_PROJECT_ID"
  fi
  local member="serviceAccount:$DEPLOYER_SA"

  # Push images to the tcq repository and move its tags.
  add_binding gcloud artifacts repositories add-iam-policy-binding "$ARTIFACT_REPO" \
    --location="$GCP_REGION" \
    --project="$GCP_PROJECT_ID" \
    --member="$member" \
    --role=roles/artifactregistry.writer
  # SSH to this VM, with sudo, through OS Login.
  add_binding gcloud compute instances add-iam-policy-binding "$VM_NAME" \
    --zone="$GCP_ZONE" \
    --project="$GCP_PROJECT_ID" \
    --member="$member" \
    --role=roles/compute.osAdminLogin
  # OS Login to a VM that runs as a service account also requires permission
  # to act as that account.
  add_binding gcloud iam service-accounts add-iam-policy-binding "$GCP_SERVICE_ACCOUNT" \
    --project="$GCP_PROJECT_ID" \
    --member="$member" \
    --role=roles/iam.serviceAccountUser
  # `gcloud compute ssh` reads the instance and project to find the address
  # and OS Login settings.
  add_binding gcloud projects add-iam-policy-binding "$GCP_PROJECT_ID" \
    --member="$member" \
    --role=roles/compute.viewer \
    --condition=None
}

# Let GitHub Actions act as the deployer service account without a stored key.
# GitHub issues each workflow job an OIDC token describing it; the provider
# below accepts a token only if every one of these claims matches, so a token
# from a fork, another branch, another workflow, or another trigger is refused
# by Google regardless of how the GitHub-side settings are configured:
#
#   - repository_id, repository_owner_id: this repository, by numeric ID,
#     which survives renames and can't be claimed by anyone else
#   - ref: the job runs on main
#   - event_name: started by hand (workflow_dispatch)
#   - environment: the job uses the `production` environment
#   - workflow_ref: the job is defined by deploy.yml on main
#
# The deployer service account then trusts identities from this provider that
# carry this repository's ID.
ensure_workload_identity() {
  local project_number mapping condition
  project_number="$(gcloud projects describe "$GCP_PROJECT_ID" --format='value(projectNumber)')"

  if ! gcloud_exists iam workload-identity-pools describe "$WIF_POOL" \
         --location=global \
         --project="$GCP_PROJECT_ID"; then
    echo "Creating workload identity pool $WIF_POOL..."
    gcloud iam workload-identity-pools create "$WIF_POOL" \
      --location=global \
      --display-name="GitHub Actions" \
      --project="$GCP_PROJECT_ID"
  fi

  mapping="google.subject=assertion.sub"
  mapping+=",attribute.repository_id=assertion.repository_id"
  mapping+=",attribute.workflow_ref=assertion.workflow_ref"
  condition="assertion.repository_id == '$GITHUB_REPO_ID'"
  condition+=" && assertion.repository_owner_id == '$GITHUB_OWNER_ID'"
  condition+=" && assertion.ref == 'refs/heads/main'"
  condition+=" && assertion.event_name == 'workflow_dispatch'"
  condition+=" && assertion.environment == 'production'"
  condition+=" && assertion.workflow_ref == '$DEPLOY_GITHUB_REPO/.github/workflows/deploy.yml@refs/heads/main'"

  # Re-applying the mapping and condition on every run keeps them in step
  # with this script (and with the repository's current name).
  local verb=update-oidc
  if ! gcloud_exists iam workload-identity-pools providers describe "$WIF_PROVIDER" \
         --workload-identity-pool="$WIF_POOL" \
         --location=global \
         --project="$GCP_PROJECT_ID"; then
    echo "Creating workload identity provider $WIF_PROVIDER..."
    verb=create-oidc
  fi
  gcloud iam workload-identity-pools providers "$verb" "$WIF_PROVIDER" \
    --workload-identity-pool="$WIF_POOL" \
    --location=global \
    --project="$GCP_PROJECT_ID" \
    --display-name="GitHub Deploy workflow" \
    --issuer-uri="https://token.actions.githubusercontent.com" \
    --attribute-mapping="$mapping" \
    --attribute-condition="$condition" \
    >/dev/null

  add_binding gcloud iam service-accounts add-iam-policy-binding "$DEPLOYER_SA" \
    --project="$GCP_PROJECT_ID" \
    --role=roles/iam.workloadIdentityUser \
    --member="principalSet://iam.googleapis.com/projects/$project_number/locations/global/workloadIdentityPools/$WIF_POOL/attribute.repository_id/$GITHUB_REPO_ID"

  WIF_PROVIDER_NAME="projects/$project_number/locations/global/workloadIdentityPools/$WIF_POOL/providers/$WIF_PROVIDER"
}

# A budget only sends alerts; it never stops anything. It's an early warning
# for abuse, so the amount defaults to something very small (or to the
# existing budget's amount, when restoring); raise it as the service grows.
# Setting BUDGET_MONTHLY_AMOUNT= (empty) in .env.production opts out.
#
# The budget is a safety net, not a prerequisite, so a failure here (typically
# a missing permission on the billing account) warns instead of aborting setup.
ensure_budget() {
  if env_has_key BUDGET_MONTHLY_AMOUNT && [ -z "${BUDGET_MONTHLY_AMOUNT:-}" ]; then
    return 0
  fi
  local display="TCQ ($GCP_PROJECT_ID)" account currency existing budget_id units nanos
  if ! account="$(gcloud billing projects describe "$GCP_PROJECT_ID" \
                    --format='value(billingAccountName.basename())' 2>/dev/null </dev/null)" \
     || ! currency="$(gcloud billing accounts describe "$account" \
                        --format='value(currencyCode)' 2>/dev/null </dev/null)" \
     || ! existing="$(gcloud billing budgets list --billing-account="$account" \
                        --filter="displayName=\"$display\"" \
                        --format='value(name.basename(),amount.specifiedAmount.units,amount.specifiedAmount.nanos)' \
                        2>/dev/null </dev/null)"; then
    echo "Warning: couldn't read billing details, so the budget alert wasn't set up." >&2
    echo "Setting one up needs Billing Account Administrator (or Costs Manager) on the" >&2
    echo "project's billing account." >&2
    return 0
  fi
  IFS=$'\t' read -r budget_id units nanos <<<"$existing"

  if ! env_has_key BUDGET_MONTHLY_AMOUNT; then
    local default=1
    if [ -n "$budget_id" ] && [ -n "$units" ]; then
      default="$units"
      if [ -n "$nanos" ] && [ "$nanos" != 0 ]; then
        default="$units.$(printf '%02d' $((nanos / 10000000)))"
      fi
    fi
    echo ""
    echo "A monthly budget emails the billing account's admins when spending"
    echo "reaches 50% and 100% of it, or is forecast to reach 100%. TCQ should"
    echo "run inside the always-free tier, so a very small budget flags any"
    echo "unexpected usage early. Raise it later as the service grows."
    while :; do
      BUDGET_MONTHLY_AMOUNT="$(prompt_with_default "Monthly budget, in $currency" "$default")"
      [[ "$BUDGET_MONTHLY_AMOUNT" =~ ^[0-9]+(\.[0-9]{1,2})?$ ]] && break
      echo "  enter an amount such as 1 or 2.50"
    done
    upsert_env BUDGET_MONTHLY_AMOUNT "$BUDGET_MONTHLY_AMOUNT"
  fi

  local amount="${BUDGET_MONTHLY_AMOUNT}${currency}" status=0
  if [ -z "$budget_id" ]; then
    echo "Creating a monthly budget of $BUDGET_MONTHLY_AMOUNT $currency with alerts..."
    gcloud billing budgets create \
      --billing-account="$account" \
      --display-name="$display" \
      --budget-amount="$amount" \
      --filter-projects="projects/$GCP_PROJECT_ID" \
      --threshold-rule=percent=0.5 \
      --threshold-rule=percent=1.0 \
      --threshold-rule=percent=1.0,basis=forecasted-spend \
      >/dev/null </dev/null || status=$?
  else
    gcloud billing budgets update "$budget_id" \
      --billing-account="$account" \
      --budget-amount="$amount" \
      >/dev/null </dev/null || status=$?
  fi
  if [ "$status" -ne 0 ]; then
    echo "Warning: setting up the budget alert failed (gcloud exited $status)." >&2
  fi
}

# ---------------------------------------------------------------------------
# Email alerts
# ---------------------------------------------------------------------------

# Names by which a later run finds what an earlier one created.
ALERT_CHANNEL_NAME="TCQ alerts"
UPTIME_CHECK_NAME="TCQ"
DOWN_POLICY_NAME="TCQ is down"
ERROR_POLICY_NAME="TCQ logged an error"

# Roughly an email address. It leaves out the characters that would need
# escaping in the JSON that the address goes into.
EMAIL_PATTERN='^[^[:space:]"\\@]+@[^[:space:]"\\@]+\.[^[:space:]"\\@]+$'

# Email ALERT_EMAIL when the site is down, or when the server logs an error.
#
# The address is kept only in .env.production and in the project's notification
# channel. The repository is public, and so are the Deploy workflow's logs, so
# it must never reach GitHub. It isn't passed to gcloud as an argument either,
# as gcloud keeps a log of its command lines.
#
# Setting ALERT_EMAIL= (empty) in .env.production opts out.
#
# Like the budget, the alerts are a safety net, not a prerequisite, so a
# failure here warns instead of aborting setup.
ensure_alerts() {
  if env_has_key ALERT_EMAIL && [ -z "${ALERT_EMAIL:-}" ]; then
    return 0
  fi
  # The channel of an earlier run also has the address to restore.
  local found channel address
  if ! found="$(gcloud beta monitoring channels list \
                  --project="$GCP_PROJECT_ID" \
                  --filter="displayName=\"$ALERT_CHANNEL_NAME\"" \
                  --format='value(name,labels.email_address)' \
                  --verbosity=error </dev/null)"; then
    echo "Warning: couldn't read the project's alerts, so they weren't set up. If gcloud's" >&2
    echo "beta commands are missing, run 'gcloud components install beta', then re-run" >&2
    echo "$SCRIPT_CMD." >&2
    return 0
  fi
  IFS=$'\t' read -r channel address <<<"$found"

  if ! env_has_key ALERT_EMAIL; then
    echo ""
    echo "Google Cloud can email you when the site is down, or when its server logs"
    echo "an error. The address is never sent to GitHub."
    while :; do
      if [ -n "$address" ]; then
        ALERT_EMAIL="$(prompt_with_default "Email address for alerts" "$address")"
      else
        read -r -p "Email address for alerts (blank for none): " ALERT_EMAIL
      fi
      [[ -z "$ALERT_EMAIL" || "$ALERT_EMAIL" =~ $EMAIL_PATTERN ]] && break
      echo "  enter an address such as alerts@example.com"
    done
    upsert_env ALERT_EMAIL "$ALERT_EMAIL"
    if [ -z "$ALERT_EMAIL" ]; then
      return 0
    fi
  elif ! [[ "$ALERT_EMAIL" =~ $EMAIL_PATTERN ]]; then
    echo "Warning: ALERT_EMAIL in .env.production isn't an email address, so the alerts" >&2
    echo "weren't set up." >&2
    return 0
  fi

  if ! apply_alerts "$channel" "$address"; then
    echo "Warning: setting up the email alerts failed. Re-run $SCRIPT_CMD to try again." >&2
  fi
}

# Create or update the notification channel, the uptime check, and the 2
# policies that join them. $1 and $2 are the existing channel and the address
# it has, if there is one. As errexit is off in a function whose status is
# tested, each step returns its own failure.
apply_alerts() {
  local channel="$1" address="$2" checks id host check="" stale=""

  if [ -z "$channel" ]; then
    echo "Creating email alerts..."
    channel="$(render_alert_channel \
      | gcloud beta monitoring channels create \
          --project="$GCP_PROJECT_ID" \
          --channel-content-from-file=- \
          --format='value(name)')" || return 1
  elif [ "$address" != "$ALERT_EMAIL" ]; then
    echo "Changing the address that alerts are sent to..."
    render_alert_channel \
      | gcloud beta monitoring channels update "$channel" \
          --channel-content-from-file=- >/dev/null || return 1
  fi

  # A check can't be given another host, so after a change of domain the old
  # domain's check is replaced.
  checks="$(gcloud monitoring uptime list-configs \
              --project="$GCP_PROJECT_ID" \
              --filter="displayName=\"$UPTIME_CHECK_NAME\"" \
              --format='value(name.basename(),monitoredResource.labels.host)' \
              --verbosity=error </dev/null)" || return 1
  while IFS=$'\t' read -r id host; do
    if [ "$host" = "$CUSTOM_DOMAIN" ]; then
      check="$id"
    else
      stale="$stale $id"
    fi
  done <<<"$checks"

  # Each of Google's 6 locations makes its own request every 5 minutes, which
  # is about 54,000 a month of the 1 million that are free.
  if [ -z "$check" ]; then
    echo "Creating an uptime check of https://$CUSTOM_DOMAIN..."
    check="$(gcloud monitoring uptime create "$UPTIME_CHECK_NAME" \
               --project="$GCP_PROJECT_ID" \
               --resource-type=uptime-url \
               --resource-labels="host=$CUSTOM_DOMAIN,project_id=$GCP_PROJECT_ID" \
               --protocol=https \
               --path=/api/health \
               --validate-ssl=true \
               --period=5 \
               --timeout=10 \
               --format='value(name.basename())' </dev/null)" || return 1
    echo "If TCQ isn't deployed yet, expect an email that it's down, until it is."
  fi

  render_down_policy "$channel" "$check" | apply_alert_policy "$DOWN_POLICY_NAME" || return 1
  render_error_policy "$channel" | apply_alert_policy "$ERROR_POLICY_NAME" || return 1

  # Only now, as Google refuses to delete a check that a policy still uses.
  for id in $stale; do
    gcloud monitoring uptime delete "$id" \
      --project="$GCP_PROJECT_ID" --quiet >/dev/null </dev/null || return 1
  done
}

# Create the alert policy named $1 from the JSON on stdin, or replace it with
# that if there is one.
apply_alert_policy() {
  local policy
  policy="$(gcloud monitoring policies list \
              --project="$GCP_PROJECT_ID" \
              --filter="displayName=\"$1\"" \
              --format='value(name)' \
              --verbosity=error </dev/null)" || return 1
  if [ -z "$policy" ]; then
    gcloud monitoring policies create \
      --project="$GCP_PROJECT_ID" --policy-from-file=- >/dev/null
  else
    gcloud monitoring policies update "${policy%%$'\n'*}" --policy-from-file=- >/dev/null
  fi
}

render_alert_channel() {
  cat <<EOF
{
  "type": "email",
  "displayName": "$ALERT_CHANNEL_NAME",
  "labels": { "email_address": "$ALERT_EMAIL" }
}
EOF
}

# A link to the Logs Explorer, showing what the filter $1 matches.
logs_url() {
  printf 'https://console.cloud.google.com/logs/query;query=%s?project=%s' \
    "$(url_encode "$1")" "$GCP_PROJECT_ID"
}

# Alerts on the channel $1 when requests from 2 or more of Google's locations
# keep failing for 5 minutes. A deploy or a reboot of the VM is over sooner, and
# a single location can have trouble of its own. An expired certificate fails
# the check too.
render_down_policy() {
  cat <<EOF
{
  "displayName": "$DOWN_POLICY_NAME",
  "severity": "CRITICAL",
  "documentation": {
    "mimeType": "text/markdown",
    "content": "Google has been unable to load https://$CUSTOM_DOMAIN/api/health from 2 or more locations for 5 minutes.\n\n[See the logs]($(logs_url 'log_id("cos_containers")')), or [check on the deployment](https://github.com/$DEPLOY_GITHUB_REPO/blob/main/docs/DEPLOYMENT.md#checking-deployment-status)."
  },
  "combiner": "OR",
  "conditions": [
    {
      "displayName": "https://$CUSTOM_DOMAIN can't be reached",
      "conditionThreshold": {
        "filter": "metric.type=\"monitoring.googleapis.com/uptime_check/check_passed\" AND metric.label.check_id=\"$2\" AND resource.type=\"uptime_url\"",
        "aggregations": [
          {
            "alignmentPeriod": "1200s",
            "perSeriesAligner": "ALIGN_NEXT_OLDER",
            "crossSeriesReducer": "REDUCE_COUNT_FALSE",
            "groupByFields": ["resource.label.*"]
          }
        ],
        "comparison": "COMPARISON_GT",
        "thresholdValue": 1,
        "duration": "300s",
        "trigger": { "count": 1 }
      }
    }
  ],
  "notificationChannels": ["$1"]
}
EOF
}

# Alerts on the channel $1 when the server logs an error, at most once an hour
# for each name that errors are logged under.
#
# Caddy's errors are left out, as it logs one for every request that arrives
# while a deploy restarts the server. So is the access log, which counts any
# answer of 500 or above as an error: the server logs what went wrong under
# another name, and a link that an agenda can't be imported from isn't its fault.
render_error_policy() {
  local filter='log_id("cos_containers") AND jsonPayload.service="tcq" AND severity>=ERROR AND NOT jsonPayload.message="http_request"'
  # ${filter//…} would do, but Bash 3.2, which macOS has, reads its quotes
  # differently.
  local json_filter
  # shellcheck disable=SC2001
  json_filter="$(sed 's/"/\\"/g' <<<"$filter")"
  cat <<EOF
{
  "displayName": "$ERROR_POLICY_NAME",
  "severity": "ERROR",
  "documentation": {
    "mimeType": "text/markdown",
    "content": "The server of https://$CUSTOM_DOMAIN logged \`\${log.extracted_label.message}\`.\n\n[See its errors]($(logs_url "$filter"))."
  },
  "combiner": "OR",
  "conditions": [
    {
      "displayName": "The server logged an error",
      "conditionMatchedLog": {
        "filter": "$json_filter",
        "labelExtractors": { "message": "EXTRACT(jsonPayload.message)" }
      }
    }
  ],
  "alertStrategy": {
    "notificationRateLimit": { "period": "3600s" },
    "autoClose": "86400s"
  },
  "notificationChannels": ["$1"]
}
EOF
}

# ---------------------------------------------------------------------------
# OAuth providers: prompt for credentials if missing
# ---------------------------------------------------------------------------

# Decide whether an OAuth provider still needs a setup prompt. Returns 0 (no
# prompt) when it's already resolved, which is true in two cases:
#   - configured: both vars are populated (non-empty); or
#   - declined: both keys are present in .env.production but left empty — the
#     state we write when the user says "no", so we never nag about it again.
# Returns non-zero only when the keys are absent entirely, i.e. the user has
# not been asked yet. Args are the variable *names*, resolved indirectly.
oauth_resolved() {
  local id_var="$1" secret_var="$2"
  # Already configured — both populated.
  if [ -n "${!id_var:-}" ] && [ -n "${!secret_var:-}" ]; then
    return 0
  fi
  # Previously declined — both keys present in the file (even if empty).
  if env_has_key "$id_var" && env_has_key "$secret_var"; then
    return 0
  fi
  return 1
}

ensure_github_oauth() {
  if oauth_resolved GITHUB_CLIENT_ID GITHUB_CLIENT_SECRET; then
    return 0
  fi

  local url callback
  url="https://${CUSTOM_DOMAIN}"
  callback="$url/auth/github/callback"

  echo ""
  echo "GitHub OAuth is not configured — \"Sign in with GitHub\" is disabled."
  echo ""
  echo "To enable GitHub sign-in, register a new OAuth App. The link below"
  echo "pre-fills the form; just click Register application:"
  echo ""
  local enc_name enc_url enc_callback
  enc_name="$(url_encode TCQ)"
  enc_url="$(url_encode "$url")"
  enc_callback="$(url_encode "$callback")"
  echo "  https://github.com/settings/applications/new?oauth_application%5Bname%5D=${enc_name}&oauth_application%5Burl%5D=${enc_url}&oauth_application%5Bcallback_url%5D=${enc_callback}"
  echo ""
  echo "If any field doesn't pre-fill, use these values:"
  echo "  Application name            TCQ"
  echo "  Homepage URL                $url"
  echo "  Authorization callback URL  $callback"
  echo ""

  if ! confirm "Register the app now and paste in its credentials?" y; then
    # Record the decision so future runs don't prompt again: writing the keys
    # empty makes this provider 'present but empty' rather than missing.
    upsert_env GITHUB_CLIENT_ID ""
    upsert_env GITHUB_CLIENT_SECRET ""
    echo ""
    echo "Skipped — future runs won't ask again. To enable GitHub later, set"
    echo "GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET in $ENV_FILE (or delete those"
    echo "empty lines to be prompted again) and re-run $SCRIPT_CMD."
    return 0
  fi

  GITHUB_CLIENT_ID="$(prompt_with_default "Client ID")"
  local secret
  read -r -s -p "Client Secret: " secret
  echo ""
  GITHUB_CLIENT_SECRET="$secret"
  # Persist the provider-agnostic callback base; the server derives GitHub's
  # callback ($url/auth/github/callback) — the URL registered above — from it.
  OAUTH_CALLBACK_BASE_URL="$url/auth"
  upsert_env GITHUB_CLIENT_ID "$GITHUB_CLIENT_ID"
  upsert_env GITHUB_CLIENT_SECRET "$GITHUB_CLIENT_SECRET"
  upsert_env OAUTH_CALLBACK_BASE_URL "$OAUTH_CALLBACK_BASE_URL"
}

# Mirrors ensure_github_oauth for ORCID. ORCID has no pre-fillable
# registration form (and no API to create a client), so instead of a deep
# link we print the developer-tools URL plus the exact redirect URI to
# register by hand. Independent of GitHub: enabling ORCID alone still writes
# the shared OAUTH_CALLBACK_BASE_URL the server needs to build callback URLs.
ensure_orcid_oauth() {
  if oauth_resolved ORCID_CLIENT_ID ORCID_CLIENT_SECRET; then
    return 0
  fi

  local url callback
  url="https://${CUSTOM_DOMAIN}"
  callback="$url/auth/orcid/callback"

  echo ""
  echo "ORCID OAuth is not configured — \"Log in with ORCID\" is disabled."
  echo ""
  echo "To enable ORCID sign-in, register a public-API client in your ORCID"
  echo "account (the account needs a verified email, or Developer tools stays"
  echo "locked). ORCID has no pre-fillable form, so register it manually:"
  echo ""
  echo "  1. Sign in at https://orcid.org, then open https://orcid.org/developer-tools"
  echo "  2. Register for the public API and add this Redirect URI exactly:"
  echo "       $callback"
  echo "  3. Note the Client ID (APP-XXXXXXXXXXXXXXXX) and Client Secret."
  echo ""
  echo "(To test against the sandbox instead, register at https://sandbox.orcid.org"
  echo "and add ORCID_BASE_URL=https://sandbox.orcid.org to $ENV_FILE.)"
  echo ""

  if ! confirm "Register the client now and paste in its credentials?" y; then
    # Record the decision so future runs don't prompt again: writing the keys
    # empty makes this provider 'present but empty' rather than missing.
    upsert_env ORCID_CLIENT_ID ""
    upsert_env ORCID_CLIENT_SECRET ""
    echo ""
    echo "Skipped — future runs won't ask again. To enable ORCID later, set"
    echo "ORCID_CLIENT_ID and ORCID_CLIENT_SECRET in $ENV_FILE (or delete those"
    echo "empty lines to be prompted again) and re-run $SCRIPT_CMD."
    return 0
  fi

  ORCID_CLIENT_ID="$(prompt_with_default "Client ID")"
  local secret
  read -r -s -p "Client Secret: " secret
  echo ""
  ORCID_CLIENT_SECRET="$secret"
  # Persist the provider-agnostic callback base; the server derives ORCID's
  # callback ($url/auth/orcid/callback) — the URI registered above — from it.
  # Harmless to re-set if ensure_github_oauth already wrote the same value.
  OAUTH_CALLBACK_BASE_URL="$url/auth"
  upsert_env ORCID_CLIENT_ID "$ORCID_CLIENT_ID"
  upsert_env ORCID_CLIENT_SECRET "$ORCID_CLIENT_SECRET"
  upsert_env OAUTH_CALLBACK_BASE_URL "$OAUTH_CALLBACK_BASE_URL"
}

# Mirrors ensure_orcid_oauth for Discord. Discord's developer portal has no
# pre-fillable form, so we print the portal URL plus the exact redirect URI to
# register by hand. Independent of the other providers: enabling Discord alone
# still writes the shared OAUTH_CALLBACK_BASE_URL the server needs to build
# callback URLs.
ensure_discord_oauth() {
  if oauth_resolved DISCORD_CLIENT_ID DISCORD_CLIENT_SECRET; then
    return 0
  fi

  local url callback
  url="https://${CUSTOM_DOMAIN}"
  callback="$url/auth/discord/callback"

  echo ""
  echo "Discord OAuth is not configured — \"Sign in with Discord\" is disabled."
  echo ""
  echo "To enable Discord sign-in, register an application. Discord has no"
  echo "pre-fillable form, so register it manually:"
  echo ""
  echo "  1. Open https://discord.com/developers/applications → New Application."
  echo "  2. Open the OAuth2 section; note the Client ID and copy the Client Secret."
  echo "  3. Under OAuth2 → Redirects, add this redirect URI exactly:"
  echo "       $callback"
  echo ""

  if ! confirm "Register the application now and paste in its credentials?" y; then
    # Record the decision so future runs don't prompt again: writing the keys
    # empty makes this provider 'present but empty' rather than missing.
    upsert_env DISCORD_CLIENT_ID ""
    upsert_env DISCORD_CLIENT_SECRET ""
    echo ""
    echo "Skipped — future runs won't ask again. To enable Discord later, set"
    echo "DISCORD_CLIENT_ID and DISCORD_CLIENT_SECRET in $ENV_FILE (or delete those"
    echo "empty lines to be prompted again) and re-run $SCRIPT_CMD."
    return 0
  fi

  DISCORD_CLIENT_ID="$(prompt_with_default "Client ID")"
  local secret
  read -r -s -p "Client Secret: " secret
  echo ""
  DISCORD_CLIENT_SECRET="$secret"
  # Persist the provider-agnostic callback base; the server derives Discord's
  # callback ($url/auth/discord/callback) — the URI registered above — from it.
  # Harmless to re-set if an earlier ensure_*_oauth wrote the same value.
  OAUTH_CALLBACK_BASE_URL="$url/auth"
  upsert_env DISCORD_CLIENT_ID "$DISCORD_CLIENT_ID"
  upsert_env DISCORD_CLIENT_SECRET "$DISCORD_CLIENT_SECRET"
  upsert_env OAUTH_CALLBACK_BASE_URL "$OAUTH_CALLBACK_BASE_URL"
}

# Mirrors ensure_orcid_oauth for Google. Google's Cloud Console has no
# pre-fillable form (and the client must be created in a GCP project), so we
# print the credentials-page URL plus the exact redirect URI to register by
# hand. Independent of GitHub/ORCID: enabling Google alone still writes the
# shared OAUTH_CALLBACK_BASE_URL the server needs to build callback URLs.
ensure_google_oauth() {
  if oauth_resolved GOOGLE_CLIENT_ID GOOGLE_CLIENT_SECRET; then
    return 0
  fi

  local url callback
  url="https://${CUSTOM_DOMAIN}"
  callback="$url/auth/google/callback"

  echo ""
  echo "Google OAuth is not configured — \"Sign in with Google\" is disabled."
  echo ""
  echo "To enable Google sign-in, create an OAuth 2.0 client. Google has no"
  echo "pre-fillable form, so create it manually:"
  echo ""
  echo "  1. Open https://console.cloud.google.com/apis/credentials"
  echo "     (configure the OAuth consent screen first if prompted)."
  echo "  2. Create Credentials → OAuth client ID → Application type: Web application."
  echo "  3. Under \"Authorised redirect URIs\" add this URI exactly:"
  echo "       $callback"
  echo "  4. Note the Client ID and Client Secret."
  echo ""

  if ! confirm "Create the client now and paste in its credentials?" y; then
    # Record the decision so future runs don't prompt again: writing the keys
    # empty makes this provider 'present but empty' rather than missing.
    upsert_env GOOGLE_CLIENT_ID ""
    upsert_env GOOGLE_CLIENT_SECRET ""
    echo ""
    echo "Skipped — future runs won't ask again. To enable Google later, set"
    echo "GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET in $ENV_FILE (or delete those"
    echo "empty lines to be prompted again) and re-run $SCRIPT_CMD."
    return 0
  fi

  GOOGLE_CLIENT_ID="$(prompt_with_default "Client ID")"
  local secret
  read -r -s -p "Client Secret: " secret
  echo ""
  GOOGLE_CLIENT_SECRET="$secret"
  # Persist the provider-agnostic callback base; the server derives Google's
  # callback ($url/auth/google/callback) — the URI registered above — from it.
  # Harmless to re-set if ensure_github_oauth/ensure_orcid_oauth wrote the same.
  OAUTH_CALLBACK_BASE_URL="$url/auth"
  upsert_env GOOGLE_CLIENT_ID "$GOOGLE_CLIENT_ID"
  upsert_env GOOGLE_CLIENT_SECRET "$GOOGLE_CLIENT_SECRET"
  upsert_env OAUTH_CALLBACK_BASE_URL "$OAUTH_CALLBACK_BASE_URL"
}

# Mirrors ensure_google_oauth for Microsoft (Entra ID). Azure has no
# pre-fillable form, so we print the App-registrations URL plus the exact
# redirect URI to register by hand. Independent of the other providers:
# enabling Microsoft alone still writes the shared OAUTH_CALLBACK_BASE_URL the
# server needs to build callback URLs.
ensure_microsoft_oauth() {
  if oauth_resolved MICROSOFT_CLIENT_ID MICROSOFT_CLIENT_SECRET; then
    return 0
  fi

  local url callback
  url="https://${CUSTOM_DOMAIN}"
  callback="$url/auth/microsoft/callback"

  echo ""
  echo "Microsoft OAuth is not configured — \"Sign in with Microsoft\" is disabled."
  echo ""
  echo "To enable Microsoft sign-in, register an app. Microsoft has no"
  echo "pre-fillable form, so register it manually:"
  echo ""
  echo "  1. Open https://entra.microsoft.com → Identity → Applications →"
  echo "     App registrations → New registration."
  echo "  2. Supported account types: \"Accounts in any organizational directory"
  echo "     and personal Microsoft accounts\" (matches the default 'common' tenant)."
  echo "  3. Add a platform → Web → Redirect URI, exactly:"
  echo "       $callback"
  echo "  4. Under Certificates & secrets, add a client secret."
  echo "  5. Note the Application (client) ID and the secret VALUE."
  echo ""
  echo "(To restrict sign-in to one tenant, set MICROSOFT_TENANT in $ENV_FILE to"
  echo "your tenant id and pick the matching account type above.)"
  echo ""

  if ! confirm "Register the app now and paste in its credentials?" y; then
    # Record the decision so future runs don't prompt again: writing the keys
    # empty makes this provider 'present but empty' rather than missing.
    upsert_env MICROSOFT_CLIENT_ID ""
    upsert_env MICROSOFT_CLIENT_SECRET ""
    echo ""
    echo "Skipped — future runs won't ask again. To enable Microsoft later, set"
    echo "MICROSOFT_CLIENT_ID and MICROSOFT_CLIENT_SECRET in $ENV_FILE (or delete"
    echo "those empty lines to be prompted again) and re-run $SCRIPT_CMD."
    return 0
  fi

  MICROSOFT_CLIENT_ID="$(prompt_with_default "Application (client) ID")"
  local secret
  read -r -s -p "Client Secret: " secret
  echo ""
  MICROSOFT_CLIENT_SECRET="$secret"
  # Persist the provider-agnostic callback base; the server derives Microsoft's
  # callback ($url/auth/microsoft/callback) — the URI registered above — from it.
  # Harmless to re-set if an earlier ensure_*_oauth wrote the same value.
  OAUTH_CALLBACK_BASE_URL="$url/auth"
  upsert_env MICROSOFT_CLIENT_ID "$MICROSOFT_CLIENT_ID"
  upsert_env MICROSOFT_CLIENT_SECRET "$MICROSOFT_CLIENT_SECRET"
  upsert_env OAUTH_CALLBACK_BASE_URL "$OAUTH_CALLBACK_BASE_URL"
}

# OAUTH_CALLBACK_BASE_URL is derived from CUSTOM_DOMAIN when the first
# provider is set up, but stored on its own, so after a domain change it
# would still name the old domain. Offer to update it, and list the redirect
# URI each configured provider needs re-registered (none of them has an API
# for that).
ensure_oauth_callback_base() {
  local expected="https://${CUSTOM_DOMAIN}/auth"
  if [ -z "${OAUTH_CALLBACK_BASE_URL:-}" ] || [ "$OAUTH_CALLBACK_BASE_URL" = "$expected" ]; then
    return 0
  fi
  echo ""
  echo "OAUTH_CALLBACK_BASE_URL is $OAUTH_CALLBACK_BASE_URL,"
  echo "but CUSTOM_DOMAIN is $CUSTOM_DOMAIN."
  if ! confirm "Change OAUTH_CALLBACK_BASE_URL to $expected?" y; then
    return 0
  fi
  OAUTH_CALLBACK_BASE_URL="$expected"
  upsert_env OAUTH_CALLBACK_BASE_URL "$OAUTH_CALLBACK_BASE_URL"

  echo ""
  echo "Update the redirect URI registered with each sign-in provider to match:"
  local pair id_var
  for pair in github:GITHUB orcid:ORCID discord:DISCORD google:GOOGLE microsoft:MICROSOFT; do
    id_var="${pair#*:}_CLIENT_ID"
    if [ -n "${!id_var:-}" ]; then
      echo "  ${pair%%:*}: $expected/${pair%%:*}/callback"
    fi
  done
}

# ---------------------------------------------------------------------------
# Sentry
# ---------------------------------------------------------------------------

# The address that Sentry gives a project: https://<public key>@<host>/<ID>.
DSN_PATTERN='^https://[[:alnum:]]+@[^[:space:]/@]+(/[^[:space:]]+)?/[0-9]+$'

# Where the server passes on errors in people's browsers. A blank answer is
# recorded as an empty value, so it isn't asked again. The project itself can
# only be created by hand, on Sentry's site.
ensure_sentry_dsn() {
  if ! env_has_key SENTRY_DSN; then
    echo ""
    echo "TCQ can report errors in people's browsers to Sentry, which emails you about"
    echo "each new one. Its free plan is enough. To set it up:"
    echo "  1. Sign up at https://sentry.io/signup/ and create a project for React."
    echo "  2. In the project's settings, under Security & Privacy, prevent the storing"
    echo "     of IP addresses, and under General, check that JavaScript source fetching"
    echo "     is enabled."
    echo "  3. Copy the project's DSN, which is under Client Keys in its settings."
    while :; do
      read -r -p "Sentry DSN (blank for none): " SENTRY_DSN
      [[ -z "$SENTRY_DSN" || "$SENTRY_DSN" =~ $DSN_PATTERN ]] && break
      echo "  enter an address such as https://0123abcd@o1.ingest.sentry.io/2"
    done
    upsert_env SENTRY_DSN "$SENTRY_DSN"
  elif [ -n "${SENTRY_DSN:-}" ] && ! [[ "$SENTRY_DSN" =~ $DSN_PATTERN ]]; then
    echo "Warning: SENTRY_DSN in .env.production isn't a DSN, so errors in people's" >&2
    echo "browsers won't reach Sentry." >&2
  fi
}

# ---------------------------------------------------------------------------
# Runtime environment: Secret Manager
# ---------------------------------------------------------------------------

# The server's runtime environment, as stored in the tcq-env secret: the
# settings in RUNTIME_ENV_KEYS that have a value. deploy.sh adds GIT_SHA and
# K_REVISION on the VM. Deploy-only settings (project, zone, budget, and so
# on) are left out: the server has no use for them.
render_runtime_env() {
  printf '%s\n' "NODE_ENV=production" "PORT=3000" "STORE=${STORE:-firestore}"
  local key
  for key in $RUNTIME_ENV_KEYS; do
    if [ "$key" != STORE ] && [ -n "${!key:-}" ]; then
      printf '%s=%s\n' "$key" "${!key}"
    fi
  done
}

# Store the runtime environment in Secret Manager. A new version is added only
# when the content changed, and only the 5 newest versions are kept (which
# stays inside the free tier while leaving some history). Only the VM's
# service account can read the values; the deployer can see version numbers,
# so deploy.sh can pin the version it deploys, but not their contents.
ensure_env_secret() {
  local desired current
  desired="$(render_runtime_env)"

  if ! gcloud_exists secrets describe "$ENV_SECRET_NAME" --project="$GCP_PROJECT_ID"; then
    echo "Creating Secret Manager secret $ENV_SECRET_NAME..."
    gcloud secrets create "$ENV_SECRET_NAME" \
      --project="$GCP_PROJECT_ID" \
      --replication-policy=automatic \
      >/dev/null
  fi

  # Empty when there is no version yet. The value is only ever compared,
  # never printed.
  current="$(gcloud secrets versions access latest \
               --secret="$ENV_SECRET_NAME" \
               --project="$GCP_PROJECT_ID" 2>/dev/null </dev/null || true)"
  ENV_SECRET_UPDATED=0
  if [ -n "$current" ] && [ "$current" != "$desired" ]; then
    # Normally this is an edit to .env.production on its way out. But the
    # secret can also be edited directly (in the Cloud Console, say), and
    # uploading would then silently undo that edit, so show which settings
    # differ (names only) and ask.
    echo ""
    echo "These settings in .env.production differ from the deployed configuration"
    echo "($ENV_SECRET_NAME, latest version):"
    comm -3 <(sort <<<"$desired") <(sort <<<"$current") \
      | sed 's/^[[:space:]]*//; s/=.*//' | sort -u | sed 's/^/  /'
    if ! confirm "Replace the deployed configuration with .env.production's?" y; then
      die "Stopped without changing $ENV_SECRET_NAME. To take the deployed values instead," \
        "remove those settings from .env.production and re-run $SCRIPT_CMD."
    fi
  fi
  if [ "$current" != "$desired" ]; then
    echo "Uploading the runtime environment to $ENV_SECRET_NAME..."
    printf '%s\n' "$desired" | gcloud secrets versions add "$ENV_SECRET_NAME" \
      --project="$GCP_PROJECT_ID" \
      --data-file=- \
      >/dev/null
    ENV_SECRET_UPDATED=1
  fi

  local version
  for version in $(gcloud secrets versions list "$ENV_SECRET_NAME" \
                     --project="$GCP_PROJECT_ID" \
                     --filter='state!=DESTROYED' \
                     --sort-by='~createTime' \
                     --format='value(name.basename())' | tail -n +6); do
    gcloud secrets versions destroy "$version" \
      --secret="$ENV_SECRET_NAME" \
      --project="$GCP_PROJECT_ID" \
      --quiet \
      >/dev/null
  done

  add_binding gcloud secrets add-iam-policy-binding "$ENV_SECRET_NAME" \
    --project="$GCP_PROJECT_ID" \
    --member="serviceAccount:$GCP_SERVICE_ACCOUNT" \
    --role=roles/secretmanager.secretAccessor \
    --condition=None
  add_binding gcloud secrets add-iam-policy-binding "$ENV_SECRET_NAME" \
    --project="$GCP_PROJECT_ID" \
    --member="serviceAccount:$DEPLOYER_SA" \
    --role=roles/secretmanager.viewer \
    --condition=None
}

# ---------------------------------------------------------------------------
# GitHub settings (read-only checks)
# ---------------------------------------------------------------------------

# The non-secret settings the Deploy workflow needs, as the KEY=VALUE block to
# store in the production environment's DEPLOY_CONFIG variable.
render_deploy_config() {
  local key
  for key in $DEPLOY_ENV_KEYS; do
    printf '%s=%s\n' "$key" "${!key}"
  done
  printf '%s\n' \
    "GCP_WORKLOAD_IDENTITY_PROVIDER=$WIF_PROVIDER_NAME" \
    "GCP_DEPLOYER_SERVICE_ACCOUNT=$DEPLOYER_SA"
}

# Check, with read-only API calls, the GitHub settings the Deploy workflow
# relies on, and print step-by-step instructions for anything missing or
# unverifiable. Nothing here changes GitHub: the token only needs read access.
check_github_settings() {
  local repo="$DEPLOY_GITHUB_REPO" all_ok=1
  local settings="https://github.com/$repo/settings"
  echo ""
  echo "Checking GitHub settings for $repo (read-only)..."

  # 1. A `production` environment that only main can deploy to. The federation
  #    condition enforces this on Google's side regardless; the environment
  #    makes GitHub refuse the job before it starts.
  #
  #    Each fallback below replaces the captured output rather than adding to
  #    it, because `gh api` prints an error's JSON body to stdout.
  local custom policies=""
  custom="$(gh api "repos/$repo/environments/production" \
              --jq '.deployment_branch_policy.custom_branch_policies // false' \
              2>/dev/null </dev/null)" || custom=missing
  if [ "$custom" = true ]; then
    policies="$(gh api "repos/$repo/environments/production/deployment-branch-policies" \
                  --jq '[.branch_policies[] | "\(.type // "branch"):\(.name)"] | sort | join(",")' \
                  2>/dev/null </dev/null)" || policies=unknown
  fi
  if [ "$custom" != true ] || [ "$policies" != "branch:main" ]; then
    all_ok=0
    echo ""
    if [ "$custom" = missing ]; then
      echo "✗ There is no \`production\` environment. (The name must be exactly"
      echo "  \`production\`: that's the name the workflow and Google check for.)"
    else
      echo "✗ The \`production\` environment doesn't limit deployments to main."
    fi
    echo "  In $settings/environments:"
    echo "    1. Open (or create, with New environment) \`production\`."
    echo "    2. Under Deployment branches and tags, choose \"Selected branches and tags\"."
    echo "    3. Add a rule for the branch \`main\`, and remove any other rules."
  fi

  # 2. DEPLOY_CONFIG, in the production environment.
  local desired actual
  desired="$(render_deploy_config)"
  if actual="$(gh variable get DEPLOY_CONFIG --env production --repo "$repo" 2>/dev/null </dev/null)"; then
    actual="$(printf '%s' "$actual" | tr -d '\r')"
  else
    actual=""
  fi
  if [ "$actual" != "$desired" ]; then
    all_ok=0
    echo ""
    if [ -z "$actual" ]; then
      echo "✗ Couldn't read the DEPLOY_CONFIG environment variable: it's missing,"
      echo "  or this token can't read variables."
    else
      echo "✗ The DEPLOY_CONFIG environment variable is out of date."
    fi
    echo "  In $settings/environments, open \`production\` and set the"
    echo "  environment variable DEPLOY_CONFIG to exactly these lines:"
    echo ""
    render_deploy_config | sed 's/^/    /'
  fi

  # 3. A ruleset that stops main from being force-pushed or deleted. "Any
  #    commit on main" is only a meaningful limit if main's history can't be
  #    rewritten. Recommended rather than required.
  local rules
  rules="$(gh api "repos/$repo/rules/branches/main" --jq '[.[].type] | join(" ")' \
             2>/dev/null </dev/null)" || rules=unknown
  if ! grep -qw non_fast_forward <<<"$rules" || ! grep -qw deletion <<<"$rules"; then
    all_ok=0
    echo ""
    echo "✗ main can be force-pushed or deleted (recommended: prevent both)."
    echo "  In $settings/rules, add a branch ruleset:"
    echo "    1. Name it \"Protect main\" and set Enforcement status to Active."
    echo "    2. Under Target branches, add \"Include default branch\"."
    echo "    3. Enable \"Restrict deletions\" and \"Block force pushes\"."
  fi

  # 4. Anyone with write access can run the Deploy workflow, and can push to
  #    main. That's fine while the only such person is the owner; beyond that,
  #    deploys should wait for the owner's approval, and main should only
  #    change through reviewed pull requests. If the collaborator list can't
  #    be read, this check is skipped.
  local logins writers=0 reviewers
  if logins="$(gh api "repos/$repo/collaborators?permission=push" --paginate \
                 --jq '.[].login' 2>/dev/null </dev/null)"; then
    writers="$(grep -c . <<<"$logins" || true)"
  fi
  if [ "$writers" -gt 1 ]; then
    reviewers="$(gh api "repos/$repo/environments/production" \
                   --jq '[.protection_rules[]? | select(.type == "required_reviewers")] | length' \
                   2>/dev/null </dev/null)" || reviewers=0
    if [ "$reviewers" -eq 0 ]; then
      all_ok=0
      echo ""
      echo "✗ $writers people can write to $repo, so any of them can deploy."
      echo "  In $settings/environments, open \`production\` and add yourself under"
      echo "  Required reviewers (with \"Prevent self-review\" off), so every deploy"
      echo "  waits for your approval. Also require pull requests (with approval)"
      echo "  in the \"Protect main\" ruleset, so main only changes through review."
    fi
  fi

  if [ "$all_ok" -eq 1 ]; then
    echo "✓ The production environment, DEPLOY_CONFIG, and the main ruleset are all in place."
  else
    echo ""
    echo "Re-run $SCRIPT_CMD afterwards to check again."
  fi
}

# ---------------------------------------------------------------------------
# Main
# ---------------------------------------------------------------------------

main() {
  ensure_gcloud
  ensure_auth
  ensure_gh

  if [ ! -f "$ENV_FILE" ]; then
    # It holds secrets, so only its owner may read it.
    (
      umask 077
      cat > "$ENV_FILE" <<'EOF'
# TCQ production environment — written and maintained by scripts/setup.sh.
# Safe to edit by hand; the script only adds or updates keys it needs. Re-run
# scripts/setup.sh after editing to apply the changes.
EOF
    )
  fi

  load_env_file "$ENV_FILE" "$RUNTIME_ENV_KEYS $DEPLOY_ENV_KEYS $SETUP_ENV_KEYS"

  ensure_github_repo
  restore_deploy_config
  ensure_project_id
  ensure_region
  ensure_zone
  ensure_vm_name
  ensure_service_account_email
  ensure_custom_domain

  ensure_project_exists
  ensure_billing_linked
  ensure_apis

  restore_runtime_env
  ensure_session_secret
  ensure_store
  ensure_admin_usernames

  ensure_firestore
  ensure_session_ttl_policy
  ensure_service_account
  ensure_artifact_registry
  ensure_registry_cleanup_policy
  ensure_static_ip
  ensure_firewall_rules
  ensure_vm
  ensure_vm_config

  ensure_deployer_service_account
  ensure_workload_identity
  ensure_budget
  ensure_alerts

  ensure_github_oauth
  ensure_orcid_oauth
  ensure_discord_oauth
  ensure_google_oauth
  ensure_microsoft_oauth
  ensure_oauth_callback_base
  ensure_sentry_dsn

  ensure_env_secret
  check_github_settings

  echo ""
  echo "Setup complete."
  if [ "$ENV_SECRET_UPDATED" -eq 1 ]; then
    echo "The runtime configuration changed; it takes effect at the next deploy."
  fi
  echo ""
  echo "Deploy from GitHub (Run workflow):"
  echo "  https://github.com/$DEPLOY_GITHUB_REPO/actions/workflows/deploy.yml"
  echo "or from this machine:"
  echo "  ./scripts/deploy.sh"
}

main "$@"
