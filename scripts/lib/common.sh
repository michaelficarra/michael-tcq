# shellcheck shell=bash
# The constants below are used by the scripts that source this file.
# shellcheck disable=SC2034
#
# Helpers shared by scripts/setup.sh and scripts/deploy.sh. This file is
# sourced, never executed: it defines functions and a few constants and has no
# side effects of its own.

# Absolute paths, resolved from this file's location so both scripts work from
# any working directory. CDPATH is cleared because, when set, it makes `cd`
# print the directory, which would end up in the captured path.
LIB_DIR="$(CDPATH='' cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(CDPATH='' cd -- "$LIB_DIR/../.." && pwd)"
ENV_FILE="$PROJECT_ROOT/.env.production"

# How to refer to the running script in "re-run …" advice.
SCRIPT_CMD="./scripts/$(basename "$0")"

# Names of GCP resources that both scripts refer to. setup.sh creates them;
# deploy.sh only ever reads or writes into them.
ARTIFACT_REPO=tcq
ENV_SECRET_NAME=tcq-env

# The env file on the VM that tcq.service passes to `docker run --env-file`.
# It lives under /var/lib because that survives reboots on Container-Optimized
# OS, and it is written only by deploy.sh, from the tcq-env secret.
VM_ENV_FILE=/var/lib/tcq/env

# Every setting the scripts know about, by where it's used. Config files are
# read through these lists (see load_env_file), so a file — or a secret or
# GitHub variable it was restored from — can never set anything else, such as
# PATH or a variable the scripts use internally.
#
# The server's settings, stored in the tcq-env secret. NODE_ENV and PORT are
# fixed, and GIT_SHA and K_REVISION are added at deploy time. A new server
# setting needs adding here, and nowhere else, to be deployed.
RUNTIME_ENV_KEYS="STORE SESSION_SECRET FIRESTORE_DATABASE_ID ADMIN_USERNAMES
  GITHUB_CLIENT_ID GITHUB_CLIENT_SECRET ORCID_CLIENT_ID ORCID_CLIENT_SECRET
  ORCID_BASE_URL DISCORD_CLIENT_ID DISCORD_CLIENT_SECRET GOOGLE_CLIENT_ID
  GOOGLE_CLIENT_SECRET MICROSOFT_CLIENT_ID MICROSOFT_CLIENT_SECRET
  MICROSOFT_TENANT OAUTH_CALLBACK_BASE_URL SENTRY_DSN"
# Where to deploy; also what GitHub's DEPLOY_CONFIG carries.
DEPLOY_ENV_KEYS="GCP_PROJECT_ID GCP_REGION GCP_ZONE VM_NAME CUSTOM_DOMAIN"
# Used only by setup.sh, so never sent to GitHub or the server.
SETUP_ENV_KEYS="GCP_SERVICE_ACCOUNT DEPLOY_GITHUB_REPO BUDGET_MONTHLY_AMOUNT
  ALERT_EMAIL"

# True if the word $1 is in the whitespace-separated list $2.
in_list() {
  local list=" $2 "
  list="${list//$'\n'/ }"
  case "$list" in
    *" $1 "*) return 0 ;;
    *) return 1 ;;
  esac
}

die() {
  printf '%s\n' "$@" >&2
  exit 1
}

# ---------------------------------------------------------------------------
# .env.production
# ---------------------------------------------------------------------------

# Update an existing KEY=VALUE line in .env.production, or append it if the
# key isn't present. Preserves line ordering and surrounding comments.
#
# The key and value reach awk through its environment rather than `-v`, which
# would expand backslash escapes in the value (corrupting a secret containing
# `\`) and show it in the process list.
upsert_env() {
  local key="$1" val="$2"
  [ -f "$ENV_FILE" ] || touch "$ENV_FILE"
  if grep -q "^${key}=" "$ENV_FILE"; then
    local tmp
    tmp="$(mktemp)"
    UPSERT_KEY="$key" UPSERT_VAL="$val" awk '
      BEGIN { k = ENVIRON["UPSERT_KEY"]; v = ENVIRON["UPSERT_VAL"] }
      index($0, k "=") == 1 { print k "=" v; next }
      { print }
    ' "$ENV_FILE" > "$tmp"
    mv "$tmp" "$ENV_FILE"
  else
    printf '%s=%s\n' "$key" "$val" >> "$ENV_FILE"
  fi
}

# True if KEY is declared in .env.production with any value, including empty.
# Mirrors the presence test upsert_env uses (^KEY=), so a bare "KEY=" line
# counts as present — that's how we tell a deliberately declined setting (key
# present but empty) apart from one that's never been asked about (key absent).
env_has_key() {
  [ -f "$ENV_FILE" ] && grep -q "^$1=" "$ENV_FILE"
}

# Read the settings named in $2 (a space-separated list) from the KEY=VALUE
# lines of the env file $1, setting and exporting each one found. Other keys,
# comments, and blank lines are skipped.
#
# Values are taken literally, never evaluated, and only listed keys are set:
# in CI the file comes from a GitHub variable, and nothing in it should be able
# to run a command or change how the scripts behave. One layer of matching
# single or double quotes around a value is removed, and a trailing CR is
# dropped so a block pasted from a Windows clipboard still parses. The
# `|| [ -n "$line" ]` reads a final line that has no newline.
load_env_file() {
  local file="$1" keys="$2" line key val n=0
  [ -f "$file" ] || return 0
  while IFS= read -r line || [ -n "$line" ]; do
    n=$((n + 1))
    line="${line%$'\r'}"
    [[ "$line" =~ ^[[:space:]]*(#|$) ]] && continue
    key="${line%%=*}"
    # Report only the line number: the line itself might hold a secret.
    if [ "$key" = "$line" ] || ! [[ "$key" =~ ^[A-Za-z_][A-Za-z0-9_]*$ ]]; then
      die "Line $n of $file isn't a KEY=VALUE setting."
    fi
    in_list "$key" "$keys" || continue
    val="${line#*=}"
    if [[ "$val" =~ ^\"(.*)\"$ || "$val" =~ ^\'(.*)\'$ ]]; then
      val="${BASH_REMATCH[1]}"
    fi
    printf -v "$key" '%s' "$val"
    export "${key?}"
  done < "$file"
}

# ---------------------------------------------------------------------------
# Prompts
# ---------------------------------------------------------------------------

# Prompt with an optional default. With a default, Enter accepts it.
# Without a default, re-prompts until a non-empty answer is given.
prompt_with_default() {
  local prompt="$1" default="${2:-}" reply
  if [ -n "$default" ]; then
    read -r -p "$prompt [$default]: " reply
    echo "${reply:-$default}"
  else
    while [ -z "${reply:-}" ]; do
      read -r -p "$prompt: " reply
    done
    echo "$reply"
  fi
}

# Yes/no prompt. Second arg is the default (y or n).
confirm() {
  local prompt="$1" default="${2:-n}" reply suffix
  if [ "$default" = "y" ]; then suffix="[Y/n]"; else suffix="[y/N]"; fi
  read -r -p "$prompt $suffix " reply
  reply="${reply:-$default}"
  [[ "$reply" =~ ^[Yy]$ ]]
}

# ---------------------------------------------------------------------------
# gcloud: install, authenticate, and query
# ---------------------------------------------------------------------------

install_gcloud_tarball() {
  local os arch url dir archive
  os="$(uname -s)"
  arch="$(uname -m)"
  case "$os" in
    Darwin)
      case "$arch" in
        arm64)  url="https://dl.google.com/dl/cloudsdk/channels/rapid/downloads/google-cloud-cli-darwin-arm.tar.gz" ;;
        x86_64) url="https://dl.google.com/dl/cloudsdk/channels/rapid/downloads/google-cloud-cli-darwin-x86_64.tar.gz" ;;
        *) echo "Unsupported macOS architecture: $arch" >&2; return 1 ;;
      esac
      ;;
    Linux)
      case "$arch" in
        x86_64|amd64)  url="https://dl.google.com/dl/cloudsdk/channels/rapid/downloads/google-cloud-cli-linux-x86_64.tar.gz" ;;
        aarch64|arm64) url="https://dl.google.com/dl/cloudsdk/channels/rapid/downloads/google-cloud-cli-linux-arm.tar.gz" ;;
        *) echo "Unsupported Linux architecture: $arch" >&2; return 1 ;;
      esac
      ;;
    *)
      echo "Unsupported OS: $os" >&2
      echo "Install gcloud manually: https://cloud.google.com/sdk/docs/install" >&2
      return 1
      ;;
  esac

  dir="$HOME/google-cloud-sdk"
  archive="$(mktemp -t gcloud.XXXXXX).tar.gz"
  echo "Downloading Google Cloud SDK..."
  curl -fsSL "$url" -o "$archive"
  echo "Extracting to $HOME..."
  tar -xzf "$archive" -C "$HOME"
  rm -f "$archive"

  echo "Running installer..."
  "$dir/install.sh" --quiet --path-update=true --command-completion=true

  export PATH="$dir/bin:$PATH"
  echo ""
  echo "Google Cloud SDK installed at $dir."
  echo "The installer added gcloud to your shell config; open a new shell"
  echo "for the PATH change to stick. This run will use $dir/bin directly."
}

install_gcloud_via_brew() {
  command -v brew >/dev/null 2>&1 || return 1
  echo "Installing Google Cloud SDK via Homebrew..."
  brew install --cask google-cloud-sdk || return 1
  local prefix candidate
  prefix="$(brew --prefix)"
  for candidate in \
    "$prefix/share/google-cloud-sdk/bin" \
    "$prefix/Caskroom/google-cloud-sdk/latest/google-cloud-sdk/bin"; do
    if [ -d "$candidate" ]; then
      export PATH="$candidate:$PATH"
      return 0
    fi
  done
  return 1
}

ensure_gcloud() {
  if command -v gcloud >/dev/null 2>&1; then
    return 0
  fi
  echo "gcloud (Google Cloud SDK) is not installed."
  echo "It's required to provision GCP resources and SSH to the VM."
  if [ ! -t 0 ] || ! confirm "Install gcloud now?" y; then
    echo "Install it manually and re-run: https://cloud.google.com/sdk/docs/install" >&2
    exit 1
  fi
  install_gcloud_via_brew || install_gcloud_tarball || exit 1
  if ! command -v gcloud >/dev/null 2>&1; then
    echo "gcloud was installed but isn't on PATH in this shell." >&2
    echo "Restart your shell and re-run $SCRIPT_CMD." >&2
    exit 1
  fi
}

ensure_auth() {
  ACTIVE_ACCOUNT="$(gcloud auth list --filter=status:ACTIVE --format='value(account)' 2>/dev/null || true)"
  if [ -z "$ACTIVE_ACCOUNT" ]; then
    echo "No active gcloud credentials found." >&2
    echo "Run this and then re-invoke $SCRIPT_CMD:" >&2
    echo "  gcloud auth login" >&2
    exit 1
  fi

  # An ACTIVE account is not necessarily a working one: `gcloud auth list` only
  # reads the local credential store, so a session that has aged out or hit an
  # org reauth policy still shows up here. Force an actual token refresh.
  #
  # The redirections are the point, not incidental tidiness. gcloud runs its
  # reauth challenge only when stdin and stderr are both TTYs, so muting stderr
  # and closing stdin turns "block on a prompt" into "exit non-zero", and we get
  # to ask the question ourselves instead of leaving the user staring at a
  # half-rendered challenge. stdout is dropped so the token is never printed.
  if gcloud auth print-access-token >/dev/null 2>&1 </dev/null; then
    return 0
  fi

  echo "" >&2
  echo "gcloud credentials for $ACTIVE_ACCOUNT need re-authentication" >&2
  echo "(expired session, revoked grant, or an organisation reauth policy)." >&2
  echo "" >&2

  # Don't even offer when stdin isn't a terminal. `gcloud auth login` needs a
  # browser and a human, so an unattended run (CI, cron, `< /dev/null`) can
  # never finish it — and confirm() reads EOF as its default, which would
  # otherwise start that unfinishable login without anyone asking for it.
  if [ ! -t 0 ]; then
    echo "Not running interactively — cannot re-authenticate here." >&2
    echo "Run this and then re-invoke $SCRIPT_CMD:" >&2
    echo "  gcloud auth login" >&2
    exit 1
  fi

  if ! confirm "Run 'gcloud auth login' now?" y; then
    echo "Run this and then re-invoke $SCRIPT_CMD:" >&2
    echo "  gcloud auth login" >&2
    exit 1
  fi

  # Deliberately unredirected: `auth login` needs the terminal for its browser
  # handoff and for whatever challenge the account's reauth policy demands.
  if ! gcloud auth login; then
    echo "gcloud auth login failed." >&2
    exit 1
  fi

  # Re-read the account — the login may have landed on a different one.
  ACTIVE_ACCOUNT="$(gcloud auth list --filter=status:ACTIVE --format='value(account)' 2>/dev/null || true)"
  if ! gcloud auth print-access-token >/dev/null 2>&1 </dev/null; then
    echo "Still unable to obtain a token for ${ACTIVE_ACCOUNT:-<none>}." >&2
    exit 1
  fi
  echo "Re-authenticated as $ACTIVE_ACCOUNT."
}

# Does the resource named by `gcloud "$@"` (always a `describe`) exist?
#
# A describe exits non-zero for two very different reasons: the resource is
# absent, or the call never got far enough to find out (expired token, missing
# permission, wrong project, network). The callers are all "describe, else
# create" (or "describe, else build"), so conflating the two turns a bad token
# into an attempt to re-create something that already exists. Return 1 only
# for a genuine not-found; anything else prints gcloud's own diagnostics and
# aborts.
#
# Capturing stderr also means it isn't a TTY, which stops gcloud from launching
# an interactive reauth challenge here — see the note in ensure_auth.
gcloud_exists() {
  local err status=0
  # `2>&1 >/dev/null`, in that order, captures stderr and discards stdout.
  err="$(gcloud "$@" 2>&1 >/dev/null </dev/null)" || status=$?
  if [ "$status" -eq 0 ]; then
    return 0
  fi

  # Covers "not found", "NOT_FOUND", "was not found", "does not exist", and the
  # "(or it may not exist)" that projects.describe returns when it won't
  # distinguish absence from lack of access.
  if grep -qiE 'not[ _]found|not exist|404' <<<"$err"; then
    return 1
  fi

  echo "gcloud $* failed:" >&2
  echo "$err" >&2
  exit 1
}

# The Artifact Registry path of the TCQ image, without a tag or digest.
image_repo() {
  printf '%s-docker.pkg.dev/%s/%s/%s' "$GCP_REGION" "$GCP_PROJECT_ID" "$ARTIFACT_REPO" "$VM_NAME"
}

# Run `gcloud compute ssh` to the VM once, with the given extra arguments.
#
# Access is through OS Login. The Deploy workflow's federated identity gets a
# short-lived OS Login certificate for each connection rather than a lasting
# key. A person's account instead has its SSH key registered in their OS Login
# profile; this makes that registration expire after 30 minutes, so a key
# copied off a laptop stops working soon after the deploy.
vm_ssh_attempt() {
  gcloud compute ssh "$VM_NAME" \
    --zone="$GCP_ZONE" \
    --project="$GCP_PROJECT_ID" \
    --ssh-key-expire-after=30m \
    --quiet \
    "$@"
}

# Run `gcloud compute ssh` to the VM with the given extra arguments, trying
# again if the VM refuses the connection.
#
# The VM asks OS Login about every connection, and OS Login sometimes refuses
# (with an HTTP 404) a user that it let in seconds before. The VM never asks
# again, so this function does. A refusal comes before anything runs on the VM,
# so trying again can't run a command twice. Other failures, such as a
# connection that drops partway through, aren't tried again. The pause between
# tries gives OS Login time: gcloud keeps a certificate that was refused, so the
# next try presents the same one again.
#
# It reads all of stdin before connecting, so that every try gets the whole
# script: give it input, not a terminal.
vm_ssh() {
  local attempts=5 pause=5 attempt=1 status input errors
  input="$(mktemp -t tcq-ssh-input.XXXXXX)"
  errors="$(mktemp -t tcq-ssh-errors.XXXXXX)"
  cat > "$input"
  while :; do
    # stdout goes straight to the caller, through fd 3, while stderr is shown
    # as it comes and also kept, to look for a refusal. `|| :` keeps `set -e`
    # from ending the script when gcloud fails, before its status is read.
    {
      vm_ssh_attempt "$@" < "$input" 2>&1 >&3 3>&- | tee "$errors" >&2
      status="${PIPESTATUS[0]}"
    } 3>&1 || :
    # ssh prints this line when the VM refuses the connection; newer versions
    # put the user and host first.
    if [ "$status" -eq 0 ] || [ "$attempt" -ge "$attempts" ] ||
      ! grep -qE '^([^ ]+@[^ ]+: )?Permission denied \(publickey' "$errors"; then
      break
    fi
    attempt=$((attempt + 1))
    echo "$VM_NAME refused the connection; trying again in ${pause}s (attempt $attempt of $attempts)..." >&2
    sleep "$pause"
  done
  rm -f "$input" "$errors"
  return "$status"
}

# Wait for SSH to the VM to work. Right after the VM is created (or OS Login is
# switched on) it can take ~30 s to accept connections; on a settled VM the
# first attempt succeeds. Its loop tries again after any failure, so it connects
# with single attempts.
wait_for_ssh() {
  echo "Waiting for SSH to $VM_NAME to be reachable (up to 60s)..."
  for _ in {1..12}; do
    if vm_ssh_attempt --command='true' >/dev/null 2>&1 </dev/null; then
      return 0
    fi
    sleep 5
  done
  die "Couldn't reach $VM_NAME over SSH after 60s." \
    "Try it by hand to see why: gcloud compute ssh $VM_NAME --zone=$GCP_ZONE --project=$GCP_PROJECT_ID"
}
