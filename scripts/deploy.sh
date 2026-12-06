#!/usr/bin/env bash
#
# Deploy one commit on main to the TCQ VM that scripts/setup.sh provisioned.
#
# The Deploy workflow in GitHub Actions (.github/workflows/deploy.yml) runs
# this script, and it works from a developer machine too, as a fallback. In
# both cases it:
#
#   1. resolves the commit (by default the tip of main) and refuses anything
#      that isn't on main;
#   2. reuses the image already built for that commit, or builds one from
#      exactly that commit's files (`git archive`, never the working tree) and
#      pushes it;
#   3. has the VM fetch the runtime environment from Secret Manager, pull the
#      image by digest, and restart, then waits until the new revision answers
#      on the VM;
#   4. points the registry's `latest` tag at the image that is now running.
#
# Rolling back is deploying an older commit. Its image is usually still in the
# registry, so a rollback runs exactly the image that ran before, with no
# rebuild.
#
# Secrets never pass through this script. The VM reads them with its own
# service account; this script only names the version of the tcq-env secret to
# use, so that every deploy records exactly which configuration it shipped.
#
# Non-secret settings are read from the file named by DEPLOY_CONFIG_FILE,
# defaulting to .env.production:
#   GCP_PROJECT_ID, GCP_REGION, GCP_ZONE, VM_NAME, CUSTOM_DOMAIN
#
# Usage:
#   ./scripts/deploy.sh [--rebuild] [<commit>]
#
#   <commit>   a commit on main, as a full or abbreviated SHA (default: the
#              tip of main on origin)
#   --rebuild  build a fresh image even if one exists for the commit
#

set -euo pipefail

# shellcheck source-path=SCRIPTDIR source=lib/common.sh
source "$(dirname "$0")/lib/common.sh"

usage() {
  echo "Usage: $SCRIPT_CMD [--rebuild] [<commit>]"
  echo ""
  echo "  <commit>   a commit on main, as a full or abbreviated SHA"
  echo "             (default: the tip of main on origin)"
  echo "  --rebuild  build a fresh image even if one exists for the commit"
}

parse_args() {
  REBUILD=0
  TARGET=""
  local arg
  for arg in "$@"; do
    case "$arg" in
      --rebuild) REBUILD=1 ;;
      -h|--help) usage; exit 0 ;;
      -*) usage >&2; die "" "Unknown option: $arg" ;;
      *)
        [ -z "$TARGET" ] || die "Only one commit can be deployed at a time."
        TARGET="$arg"
        ;;
    esac
  done
}

# Docker is needed only to build an image, which a rollback usually skips.
ensure_docker() {
  if ! command -v docker >/dev/null 2>&1; then
    echo "docker is not installed." >&2
    echo "It's required to build the TCQ image and push it to Artifact Registry." >&2
    echo "Install it from https://docs.docker.com/get-docker/ and re-run." >&2
    exit 1
  fi

  if docker info >/dev/null 2>&1; then
    return 0
  fi

  # The CLI is present but nothing is listening. Name the endpoint it tried:
  # the usual non-obvious cause is a context pointing at a runtime that isn't
  # the one currently running.
  echo ""
  echo "Docker is installed but no daemon is reachable."
  local endpoint
  endpoint="$(docker context inspect --format '{{.Endpoints.docker.Host}}' 2>/dev/null || true)"
  if [ -n "$endpoint" ]; then
    echo "The '$(docker context show 2>/dev/null || echo default)' context points at $endpoint."
  fi
  echo ""

  # On macOS this is almost always Docker Desktop installed but not started.
  # Offer to start it rather than making the user go and find the app.
  if [ "$(uname -s)" = "Darwin" ] && [ -d /Applications/Docker.app ]; then
    if [ -t 0 ] && confirm "Start Docker Desktop now?" y; then
      open -a Docker
      printf 'Waiting for the Docker daemon'
      local waited=0
      while [ "$waited" -lt 120 ]; do
        if docker info >/dev/null 2>&1; then
          printf ' ready.\n\n'
          return 0
        fi
        printf '.'
        sleep 2
        waited=$((waited + 2))
      done
      printf '\n'
      echo "Docker Desktop hasn't come up after 120s." >&2
      echo "Check whether it finished starting, then re-run $SCRIPT_CMD." >&2
      exit 1
    fi
    echo "Start Docker Desktop, wait for it to finish starting, then re-run:" >&2
    echo "  open -a Docker && $SCRIPT_CMD" >&2
    exit 1
  fi

  echo "Start the Docker daemon and re-run $SCRIPT_CMD." >&2
  echo "If you use a non-Desktop runtime (colima, podman, OrbStack), start that" >&2
  echo "and check 'docker context ls' points at its socket." >&2
  exit 1
}

# Set COMMIT_SHA and COMMIT_SUBJECT, refusing anything that isn't on main.
#
# Only hex SHAs are accepted, which rules out branch names, `HEAD~1`-style
# expressions, and anything git could read as an option. The fetch updates
# origin/main from the remote, so "on main" means on main as GitHub has it,
# not as this clone last saw it.
resolve_commit() {
  if [ -n "$TARGET" ] && ! [[ "$TARGET" =~ ^[0-9a-f]{7,40}$ ]]; then
    die "Expected a commit SHA (7 to 40 lowercase hex digits)."
  fi
  git -C "$PROJECT_ROOT" rev-parse --is-inside-work-tree >/dev/null 2>&1 \
    || die "Not inside a git working tree."

  local main_ref=refs/remotes/origin/main
  echo "Fetching main from origin..."
  git -C "$PROJECT_ROOT" fetch --quiet origin "+refs/heads/main:$main_ref"

  COMMIT_SHA="$(git -C "$PROJECT_ROOT" rev-parse --verify --quiet "${TARGET:-$main_ref}^{commit}")" \
    || die "No commit $TARGET in this repository (or the abbreviation is ambiguous)."
  if ! git -C "$PROJECT_ROOT" merge-base --is-ancestor "$COMMIT_SHA" "$main_ref"; then
    die "$COMMIT_SHA is not on main. Only commits on main can be deployed."
  fi
  COMMIT_SUBJECT="$(git -C "$PROJECT_ROOT" log -1 --format=%s "$COMMIT_SHA")"
  echo "Commit: $COMMIT_SHA $COMMIT_SUBJECT"
}

require_config() {
  local file="${DEPLOY_CONFIG_FILE:-$ENV_FILE}" key missing=()
  load_env_file "$file" "$DEPLOY_ENV_KEYS"
  for key in $DEPLOY_ENV_KEYS; do
    if [ -z "${!key:-}" ]; then
      missing+=("$key")
    fi
  done
  if [ ${#missing[@]} -gt 0 ]; then
    die "Missing from $file: ${missing[*]}" \
      "Run ./scripts/setup.sh to configure the deployment."
  fi
}

# A local deploy shows what it's about to ship and asks first. The workflow
# needs no prompt: its inputs already say what to deploy.
confirm_local() {
  if [ -n "${CI:-}" ] || [ ! -t 0 ]; then
    return 0
  fi
  echo ""
  confirm "Deploy ${COMMIT_SHA:0:12} (\"$COMMIT_SUBJECT\") to https://$CUSTOM_DOMAIN?" y \
    || die "Cancelled."
}

# Pin the configuration this deploy ships: the latest version of tcq-env now,
# even if setup.sh uploads a newer one while the deploy is running.
resolve_config_version() {
  CONFIG_VERSION="$(gcloud secrets versions describe latest \
                      --secret="$ENV_SECRET_NAME" \
                      --project="$GCP_PROJECT_ID" \
                      --format='value(name.basename())' </dev/null)" \
    || die "Couldn't read the latest version of the $ENV_SECRET_NAME secret." \
      "Run ./scripts/setup.sh to create it."
  echo "Configuration: $ENV_SECRET_NAME version $CONFIG_VERSION"
}

# Set IMAGE_REPO, IMAGE_DIGEST, and IMAGE_SOURCE (built or reused).
prepare_image() {
  IMAGE_REPO="$(image_repo)"
  local tagged="$IMAGE_REPO:$COMMIT_SHA"

  if [ "$REBUILD" -eq 0 ] && gcloud_exists artifacts docker images describe "$tagged"; then
    echo "Reusing the image already built for this commit."
    IMAGE_SOURCE=reused
  else
    ensure_docker
    gcloud auth configure-docker "${GCP_REGION}-docker.pkg.dev" --quiet >/dev/null
    echo ""
    echo "Building the image for ${COMMIT_SHA:0:12} (linux/amd64)..."
    # The build context is exactly the commit's tracked files. Untracked and
    # ignored files in the working tree (.env.production, credentials) never
    # reach the Docker daemon, and the image matches the commit it's named for.
    git -C "$PROJECT_ROOT" archive --format=tar "$COMMIT_SHA" \
      | docker build --platform linux/amd64 -t "$tagged" -
    echo ""
    echo "Pushing the image..."
    docker push "$tagged"
    IMAGE_SOURCE=built
    # The digest Docker recorded for what it just pushed, rather than whatever
    # the tag names by the time the registry is asked.
    local repo_digests repo_digest
    repo_digests="$(docker image inspect --format '{{range .RepoDigests}}{{println .}}{{end}}' "$tagged")"
    repo_digest="$(grep -m 1 -F "$IMAGE_REPO@" <<<"$repo_digests" || true)"
    IMAGE_DIGEST="${repo_digest##*@}"
  fi

  if [ -z "${IMAGE_DIGEST:-}" ]; then
    IMAGE_DIGEST="$(gcloud artifacts docker images describe "$tagged" \
                      --format='value(image_summary.digest)' </dev/null)"
  fi
  [ -n "$IMAGE_DIGEST" ] || die "Couldn't find the digest of $tagged."
  echo "Image: $IMAGE_REPO@$IMAGE_DIGEST"
}

# Install the new configuration and image on the VM and restart TCQ. Everything
# happens in one SSH session, driven by the script below, which gets only
# non-secret arguments. Any failure before the restart leaves the running
# version untouched.
deploy_to_vm() {
  # K_REVISION is the per-deploy identifier the server reports via
  # /api/version and `server:revision`, so meeting tabs can detect a redeploy
  # and refresh themselves. It's `<sha>-<unix-epoch>` so that it also changes
  # when the same commit is redeployed (for example with new configuration).
  K_REVISION="${COMMIT_SHA}-$(date +%s)"

  # The settings the VM may take from the secret, as an ERE alternation.
  local allowed
  allowed="$(printf '%s' "NODE_ENV PORT $RUNTIME_ENV_KEYS" | tr -s ' \n' '||')"

  wait_for_ssh
  echo "Deploying to $VM_NAME..."
  # The body is wrapped in a function so bash reads all of it before running
  # any of it; otherwise a command that reads stdin could swallow the rest of
  # the script.
  if ! vm_ssh --command="bash -s -- $(printf '%q ' \
         "$GCP_PROJECT_ID" "$ENV_SECRET_NAME" "$CONFIG_VERSION" "$VM_ENV_FILE" \
         "${GCP_REGION}-docker.pkg.dev" "$IMAGE_REPO" "$IMAGE_DIGEST" \
         "$COMMIT_SHA" "$K_REVISION" "$allowed")" \
    <<'REMOTE'
main() {
  set -euo pipefail
  local project="$1" secret="$2" version="$3" env_file="$4" registry="$5"
  local image_repo="$6" digest="$7" git_sha="$8" revision="$9" allowed="${10}"
  local image="$image_repo@$digest"
  # Unique per deploy, so two deploys at once can't mix up each other's files.
  # The path is expanded now: the trap runs after main's locals are gone.
  local new_env="$env_file.new.$$"
  # shellcheck disable=SC2064
  trap "sudo rm -f $(printf '%q' "$new_env")" EXIT

  # On a freshly provisioned VM, SSH comes up before cloud-init has written the
  # systemd units. Exit codes from `cloud-init status --wait`:
  #   0  done, no errors
  #   1  fatal error — bail
  #   2  done, but with recoverable errors (extended_status: degraded done).
  #      On COS this fires routinely because cloud-init's network-activator
  #      probe runs before the network stack is fully up; write_files and
  #      runcmd still execute correctly, so treat as success.
  local rc=0
  sudo cloud-init status --wait >/dev/null || rc=$?
  if [ "$rc" -eq 1 ]; then
    echo "cloud-init reported a fatal error; inspect it with 'sudo cloud-init status --long'." >&2
    exit 1
  fi
  if ! grep -qF -- "--env-file=$env_file" /etc/systemd/system/tcq.service; then
    echo "tcq.service doesn't read $env_file; run ./scripts/setup.sh to update the VM." >&2
    exit 1
  fi

  # 1. Fetch the runtime environment with the VM's own service account. The
  #    access token and the secret stay in this shell's variables and pipes:
  #    they never appear in a process's arguments or in any output.
  echo "Fetching configuration version $version..."
  local token payload
  token="$(curl -fsS -H 'Metadata-Flavor: Google' \
             http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token \
           | sed -n 's/.*"access_token" *: *"\([^"]*\)".*/\1/p')"
  if [ -z "$token" ]; then
    echo "Couldn't get an access token from the metadata server." >&2
    exit 1
  fi
  payload="$(printf 'Authorization: Bearer %s\n' "$token" \
             | curl -fsS -H @- \
                 "https://secretmanager.googleapis.com/v1/projects/$project/secrets/$secret/versions/$version:access" \
             | sed -n 's/.*"data" *: *"\([^"]*\)".*/\1/p')"
  unset token
  if [ -z "$payload" ]; then
    echo "Configuration version $version came back empty." >&2
    exit 1
  fi
  # Only the server's known settings are kept, so a line added to the secret
  # can't set anything else in the container's environment (NODE_OPTIONS,
  # say).
  {
    printf '%s' "$payload" | base64 -d | grep -E "^($allowed)=" || true
    printf 'GIT_SHA=%s\nK_REVISION=%s\n' "$git_sha" "$revision"
  } | sudo bash -c 'umask 077 && cat > "$1"' _ "$new_env"
  unset payload
  if ! sudo grep -q '^SESSION_SECRET=.' "$new_env"; then
    echo "Configuration version $version has no SESSION_SECRET; refusing to deploy it." >&2
    exit 1
  fi
  # Name — never show — the settings this deploy changes, so every deploy's
  # log records configuration changes, including any made outside setup.sh.
  local changed
  changed="$(sudo bash -c 'comm -3 <(sort "$1" 2>/dev/null) <(sort "$2")' _ "$env_file" "$new_env" \
               | sed 's/^[[:space:]]*//; s/=.*//' | grep -vxE 'GIT_SHA|K_REVISION' \
               | sort -u | paste -sd ' ' - || true)"
  echo "Settings changed by this deploy: ${changed:-none}"

  # 2. Pull by digest, so the VM runs exactly the image this deploy chose,
  #    whatever has happened to the registry's tags since. COS's root
  #    filesystem (including /root) is read-only, so Docker's config goes in
  #    /var/lib/tcq — the same HOME tcq.service uses.
  echo "Pulling the image..."
  sudo env HOME=/var/lib/tcq docker-credential-gcr configure-docker --registries="$registry" >/dev/null
  sudo env HOME=/var/lib/tcq docker pull --quiet "$image" >/dev/null

  # 3. Swap in the new configuration and image together, then restart.
  #    tcq.service runs whatever the local `latest` tag names.
  sudo mv "$new_env" "$env_file"
  sudo env HOME=/var/lib/tcq docker tag "$image" "$image_repo:latest"
  sudo systemctl restart tcq.service

  # 4. Wait for the new revision to answer. Servers from before `revision`
  #    was added to /api/version (May 2026) report only the commit, which is
  #    as good: the old container stopped before `systemctl restart` returned.
  echo "Waiting for revision $revision to start (up to 2 minutes)..."
  local body
  for _ in {1..24}; do
    body="$(curl -fsS -H 'Accept: application/json' http://127.0.0.1:3000/api/version 2>/dev/null || true)"
    if [[ "$body" == *"\"revision\":\"$revision\""* ]] \
       || { [[ "$body" != *'"revision":"'* ]] && [[ "$body" == *"\"sha\":\"$git_sha\""* ]]; }; then
      echo "Revision $revision is up."
      return 0
    fi
    sleep 5
  done
  # Only systemd's view of the unit, never the server's own log lines: this
  # output can end up in a public GitHub Actions log, and the server logs
  # users' requests and meeting activity.
  echo "Revision $revision didn't start within 2 minutes." >&2
  sudo systemctl show tcq.service -p ActiveState -p SubState -p NRestarts -p ExecMainStatus >&2
  exit 1
}
main "$@"
REMOTE
  then
    die "The deploy didn't complete. See the server's logs with:" \
      "  gcloud compute ssh $VM_NAME --zone=$GCP_ZONE --project=$GCP_PROJECT_ID --command='sudo journalctl -u tcq.service -n 100 --no-pager'" \
      "or in Cloud Logging (resource.type=\"gce_instance\")."
  fi
}

# Point the registry's `latest` tag at the image now running. It moves only
# after a deploy succeeds, so it always names the image in production, which
# also keeps the registry's cleanup policy from deleting that image.
#
# Moving an existing tag is an update, which the deployer's writer role
# allows. (`gcloud artifacts docker tags add` would delete and recreate the
# tag instead, which it doesn't.) The tag only needs creating the first time.
move_latest_tag() {
  local args=(latest --location="$GCP_REGION" --repository="$ARTIFACT_REPO"
              --package="$VM_NAME" --version="$IMAGE_DIGEST" --project="$GCP_PROJECT_ID")
  local err
  if err="$(gcloud artifacts tags update "${args[@]}" 2>&1 >/dev/null </dev/null)"; then
    return 0
  fi
  if [[ "$err" == *NOT_FOUND* ]] \
     && err="$(gcloud artifacts tags create "${args[@]}" 2>&1 >/dev/null </dev/null)"; then
    return 0
  fi
  printf '%s\n' "$err" >&2
  die "TCQ is running ${COMMIT_SHA:0:12}, but the registry's latest tag couldn't be moved to it." \
    "Deploying the same commit again retries this step."
}

# In GitHub Actions, record what was deployed on the run's summary page.
write_summary() {
  if [ -z "${GITHUB_STEP_SUMMARY:-}" ]; then
    return 0
  fi
  local commit_url="${GITHUB_SERVER_URL:-https://github.com}/${GITHUB_REPOSITORY:-}/commit/$COMMIT_SHA"
  {
    echo "### Deployed to https://$CUSTOM_DOMAIN"
    echo ""
    echo "- Commit: [\`${COMMIT_SHA:0:12}\`]($commit_url) $COMMIT_SUBJECT"
    echo "- Image: \`$IMAGE_DIGEST\` ($IMAGE_SOURCE)"
    echo "- Configuration: \`$ENV_SECRET_NAME\` version $CONFIG_VERSION"
    echo "- Revision: \`$K_REVISION\`"
  } >> "$GITHUB_STEP_SUMMARY"
}

main() {
  parse_args "$@"
  resolve_commit
  require_config
  confirm_local
  ensure_gcloud
  ensure_auth
  resolve_config_version
  prepare_image
  deploy_to_vm
  write_summary
  move_latest_tag

  echo ""
  echo "Deployed ${COMMIT_SHA:0:12} to https://$CUSTOM_DOMAIN"
}

main "$@"
