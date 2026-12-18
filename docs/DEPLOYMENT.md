# Deploying TCQ

TCQ is deployed as Docker containers on a Google Compute Engine VM running Container-Optimized OS (COS), with Caddy in front of it for automatic HTTPS and Firestore for persistent storage. See [ARCHITECTURE.md](ARCHITECTURE.md) for the rationale behind these choices.

The architecture is chosen to be as hands-off as a self-hosted setup gets:

- **COS** is a minimal OS for running containers, with no packages to manage. It doesn't update itself by default, so keeping it patched is the one thing to remember (see [Configuration Notes](#configuration-notes)).
- **Caddy** runs as a Docker container in front of TCQ and obtains a Let's Encrypt certificate for the configured domain automatically. Renewals happen on its own; nothing to remember.
- **systemd** units (one per container) restart automatically on crash and on boot, so the only manual recovery scenario is a VM-wide failure.
- **Cloud Logging** picks up container stdout/stderr via the COS-built-in fluent-bit forwarding, activated by the `google-logging-enabled=true` instance metadata flag. The structured JSON logs the server emits show up as queryable LogEntry records.
- **Cloud Monitoring** picks up VM metrics the same way via `google-monitoring-enabled=true`. It can also email you when the site is down or the server logs an error.

Deployment has two parts:

- **`scripts/setup.sh`** provisions everything, once, from your machine: it walks you through GCP setup interactively (installing `gcloud` if needed, creating the project, linking billing, and provisioning Firestore, the service accounts, the Artifact Registry repo, the static IP, the firewall rule, the VM, a budget alert, email alerts, and the access GitHub Actions needs to deploy), stores the server's configuration in Secret Manager, and checks the GitHub settings deploys rely on. Re-running it is also how configuration changes are applied.
- **The Deploy workflow** in GitHub Actions ships any commit on `main` to the VM, from a "Run workflow" button. It runs `scripts/deploy.sh`, which builds the image (or reuses the one already built for that commit), has the VM fetch its configuration from Secret Manager and pull the image, and restarts TCQ. The same script also works from your machine, as a fallback.

## Configuration

TCQ uses environment-specific `.env` files:

| File               | Purpose                                                 | Committed to git? |
| ------------------ | ------------------------------------------------------- | ----------------- |
| `.env.development` | Local development defaults (no secrets)                 | Yes               |
| `.env.test`        | Settings for the end-to-end tests (no secrets)          | Yes               |
| `.env.production`  | Production settings and secrets, edited on your machine | No (gitignored)   |

The server loads `.env.development`, `.env.test`, or `.env.production` based on `NODE_ENV`. In development (`npm run dev`), `NODE_ENV` is unset so `.env.development` is used.

In production, `.env.production` is where settings are edited, and `scripts/setup.sh` copies each setting to where it's used:

| Settings                                                                                              | Where they end up                                                                   |
| ----------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| The server's settings and secrets (`SESSION_SECRET`, OAuth credentials, `ADMIN_USERNAMES`, and so on) | The `tcq-env` secret in Secret Manager, which the VM reads at each deploy           |
| Where to deploy (`GCP_PROJECT_ID`, `GCP_REGION`, `GCP_ZONE`, `VM_NAME`, `CUSTOM_DOMAIN`)              | The `DEPLOY_CONFIG` variable of the repository's `production` environment on GitHub |
| `CUSTOM_DOMAIN`                                                                                       | Also the VM's Caddyfile, and the uptime check behind the email alerts               |
| `DEPLOY_GITHUB_REPO`                                                                                  | The Workload Identity Federation condition that says which repository may deploy    |
| `GCP_SERVICE_ACCOUNT`                                                                                 | The VM, as the service account it runs as                                           |
| `BUDGET_MONTHLY_AMOUNT`                                                                               | The project's budget alert                                                          |
| `ALERT_EMAIL`                                                                                         | The notification channel of the project's email alerts                              |

On the VM, the systemd unit passes `NODE_ENV=production` and the rest of the server config via `--env-file=/var/lib/tcq/env`, which each deploy writes from the `tcq-env` secret. See [Changing Configuration](#changing-configuration) for how to change a setting, and [Restoring `.env.production`](#restoring-envproduction) if you lose the file.

## Prerequisites

- A [Google Cloud](https://cloud.google.com/) account.
- A domain name you can point at the VM via an A record. **Required** — Caddy uses it to obtain a TLS certificate. The setup script asks for it up front and will let you set up DNS while it provisions; HTTPS starts working once both DNS and the VM are in place.
- The repository on GitHub, and admin access to it for a few one-time settings in its web UI.
- The [GitHub CLI](https://cli.github.com) (`gh`), signed in. The setup script only reads from GitHub, so a token with read-only access to the repository is enough.
- The [Google Cloud CLI](https://cloud.google.com/sdk/docs/install) (`gcloud`) — the setup script offers to install it if it's missing. Setup is interactive: it needs a terminal both for its own prompts and in case your gcloud session has expired and needs re-authenticating.
- [Docker](https://docs.docker.com/get-docker/), only if you'll [deploy from your machine](#from-your-machine) a commit that has no image yet. Deploys from GitHub need nothing installed locally.

## First-Time Setup (Recommended)

1. Run `gcloud auth login` and `gh auth login` (the setup script will tell you to if you haven't).
2. Run `./scripts/setup.sh`.
3. Follow the GitHub instructions it prints, then re-run it to check them.
4. Point your domain's DNS at the IP address it prints.
5. Deploy: in the repository's **Actions** tab, open **Deploy** and click **Run workflow**.

The script will:

- Offer to install `gcloud` via Homebrew (if available) or the official tarball, when it isn't already on your PATH.
- Check that your gcloud credentials actually work, not merely that an account is signed in. A session that has expired or hit an organisation reauth policy still shows as active in `gcloud auth list`, so the script forces a token refresh up front and offers to run `gcloud auth login` for you when it fails. When it isn't running interactively it prints the instruction and exits instead, since a browser login can't be completed unattended.
- Prompt for the values it needs — the GitHub repository that will deploy, GCP project ID, region/zone, VM name, custom domain, admin GitHub usernames, a monthly budget, an email address for alerts, and, if you want to use Sentry, its DSN.
- Let you pick a billing account from a menu of those attached to your gcloud account.
- Create the GCP project (if new), link billing, enable the required APIs, create the Firestore database, the VM service account (with the right IAM bindings), and the Artifact Registry repository, with a cleanup policy that keeps storage inside the free tier.
- Reserve a static external IP, create a firewall rule for tcp:80 and tcp:443.
- Generate `SESSION_SECRET` and write everything collected so far to `.env.production`.
- Provision the VM with cloud-init that installs the systemd units (`tcq`, `caddy`, and `tcq-firewall`) on first boot, and print the static IP so you can configure your DNS A record. For a VM that already exists, it brings the VM's systemd unit and Caddyfile up to date instead.
- Set up the `tcq-deployer` service account and the Workload Identity Federation that lets the Deploy workflow act as it (see [Security Model](#security-model)).
- Create a budget that emails the billing account's admins when spending reaches 50% and 100% of the amount you chose, or is forecast to reach 100%. The default is a single unit of the billing account's currency: TCQ should run inside the always-free tier, so any spending at all is worth hearing about. Raise it later as the service grows.
- Set up alerts that email the address you gave when the site has been down for 5 minutes, or when the server logs an error. The address is kept only in `.env.production` and Google Cloud, so it isn't published along with the repository. Leave it blank for no alerts. Until the first deploy, expect an email that TCQ is down.
- Print a pre-filled GitHub OAuth App registration URL. Click it, hit **Register application**, and copy the Client ID and Client Secret back into the prompt.
- Then offer the same for **ORCID**, **Discord**, **Google**, and **Microsoft**: none has a pre-fillable form, so the script prints the registration URL and the exact redirect URI to register, then accepts the Client ID and Client Secret at the prompt. Skipping any provider just leaves it disabled, and the script records the choice by writing that provider's `CLIENT_ID`/`CLIENT_SECRET` to `.env.production` as empty lines — so later runs won't re-prompt for it. (Delete those empty lines to be asked again.)
- Offer to report errors in people's browsers to [Sentry](https://sentry.io), and say how to set up a project for them there. Leave its DSN blank to go without.
- Store the server's settings in the `tcq-env` secret in Secret Manager.
- Check the GitHub settings the Deploy workflow relies on, and print step-by-step instructions for any that are missing: the `production` environment limited to `main`, its `DEPLOY_CONFIG` variable (the script prints the exact value to paste), and a ruleset that stops `main` from being force-pushed or deleted.

Every step is idempotent. Re-running the script with a fully populated `.env.production` applies only what has changed, and asks only to confirm a change of configuration (see [Changing Configuration](#changing-configuration)).

Until the first deploy, the VM's `tcq` unit fails and retries every 5 seconds, because there's no image or configuration on the VM yet. That's harmless; the first deploy starts it.

## First-Time Setup (Manual)

If you'd rather provision by hand — for learning purposes, or because you want finer control than the script offers — follow these steps. Each one explains _why_ it exists so you can skip or vary it sensibly.

### 1. Create a GCP project

_Why:_ every GCP resource (Firestore, Compute Engine, Artifact Registry) lives inside a project. This also becomes the active context for the rest of the `gcloud` calls below.

```sh
gcloud projects create <your-project-id> --name="TCQ"
gcloud config set project <your-project-id>
```

### 2. Link a billing account

_Why:_ Compute Engine, Artifact Registry, and Firestore all require a billing account attached, even though TCQ on an `e2-micro` fits comfortably inside the always-free tier (enough hours for 1 `e2-micro` to run all month, in `us-east1`, `us-central1`, or `us-west1`).

```sh
gcloud billing accounts list --filter=open=true
gcloud billing projects link <your-project-id> --billing-account=<account-id>
```

### 3. Enable required APIs

_Why:_ each of these is disabled by default on new projects; using them before they're enabled returns a 403. `secretmanager` holds the server's configuration; `iam`, `iamcredentials`, and `sts` let GitHub Actions exchange its identity token for the deployer service account; `oslogin` lets that account SSH to the VM; `billingbudgets` is for the budget alert.

```sh
gcloud services enable \
  compute.googleapis.com \
  firestore.googleapis.com \
  artifactregistry.googleapis.com \
  logging.googleapis.com \
  monitoring.googleapis.com \
  secretmanager.googleapis.com \
  iam.googleapis.com \
  iamcredentials.googleapis.com \
  sts.googleapis.com \
  oslogin.googleapis.com \
  billingbudgets.googleapis.com
```

### 4. Create a Firestore database

_Why:_ Firestore holds persistent meeting state. Use the region that the VM will be in, for low-latency reads and to avoid cross-region egress charges, which means one of those where an `e2-micro` is free: `us-east1`, `us-central1`, or `us-west1`. Firestore's own free quota goes to the first database created in a project, whatever its ID or location, and to no others.

```sh
gcloud firestore databases create --location=us-central1
```

Or with a custom database ID:

```sh
gcloud firestore databases create --location=us-central1 --database=<your-database-id>
```

### 5. Enable a TTL policy on the `sessions` collection

_Why:_ The session store writes one document per login. Without TTL, the `sessions` collection grows unboundedly. The server populates a top-level `expireAt` `Timestamp` (cookie expiry + 24h) on every session write; this policy tells Firestore to delete documents whose `expireAt` is in the past.

```sh
gcloud firestore fields ttls update expireAt \
  --collection-group=sessions \
  --enable-ttl
```

If you used a custom database ID in step 4, add `--database=<your-database-id>`.

### 6. Create a service account for the VM

_Why:_ the VM needs an identity that can read Firestore, pull container images from Artifact Registry, and write to Cloud Logging and Monitoring without shipping a key file. The first four bindings grant those (step 11 adds read access to the configuration secret); the last grants you the right to attach this service account to the VM.

```sh
gcloud iam service-accounts create tcq-vm --display-name="TCQ VM"

for role in \
    roles/datastore.user \
    roles/artifactregistry.reader \
    roles/logging.logWriter \
    roles/monitoring.metricWriter; do
  gcloud projects add-iam-policy-binding <your-project-id> \
    --member="serviceAccount:tcq-vm@<your-project-id>.iam.gserviceaccount.com" \
    --role="$role"
done

gcloud projects add-iam-policy-binding <your-project-id> \
  --member="user:$(gcloud config get account)" \
  --role="roles/iam.serviceAccountUser"
```

### 7. Create an Artifact Registry repository

_Why:_ the VM pulls the TCQ image from somewhere; Artifact Registry is Google's first-party Docker registry. Every deployed commit leaves an image tagged with its SHA, which is what makes rollbacks instant, so the cleanup policy keeps the 10 newest images and the one tagged `latest` (the one running) and deletes the rest once they're 30 days old. That keeps storage inside the free tier; rolling back further than that still works, because the deploy script rebuilds an image that's no longer there.

```sh
gcloud artifacts repositories create tcq --repository-format=docker --location=us-central1

cat > cleanup-policy.json <<'EOF'
[
  {"name": "keep-deployed", "action": {"type": "Keep"},
   "condition": {"tagState": "tagged", "tagPrefixes": ["latest"]}},
  {"name": "keep-recent", "action": {"type": "Keep"},
   "mostRecentVersions": {"keepCount": 10}},
  {"name": "delete-old", "action": {"type": "Delete"},
   "condition": {"tagState": "any", "olderThan": "30d"}}
]
EOF
gcloud artifacts repositories set-cleanup-policies tcq \
  --location=us-central1 --policy=cleanup-policy.json --no-dry-run
```

### 8. Reserve a static external IP

_Why:_ a static IP keeps the VM's address stable across stop/start cycles and reboots — important because your DNS A record points at it. The IP is free while attached to a running VM.

```sh
gcloud compute addresses create tcq-ip --region=us-central1
gcloud compute addresses describe tcq-ip --region=us-central1 --format='value(address)'
```

Note the address — it's what your DNS A record will point at.

### 9. Create a firewall rule

_Why:_ Compute Engine VMs have an implicit-deny firewall by default. The rule below opens tcp:80 (Let's Encrypt HTTP-01 validation, plus the redirect Caddy serves) and tcp:443 (HTTPS) only on VMs tagged `tcq-server`.

```sh
gcloud compute firewall-rules create tcq-allow-http-https \
  --direction=INGRESS \
  --action=ALLOW \
  --rules=tcp:80,tcp:443 \
  --source-ranges=0.0.0.0/0 \
  --target-tags=tcq-server
```

This VPC rule alone is **not** sufficient: Container-Optimized OS also runs a host-level firewall (`iptables` with a default-deny INPUT chain that permits only SSH, ICMP, and established connections), so the VM itself drops inbound 80/443 even after the VPC rule allows them. The cloud-init in step 12 installs a `tcq-firewall` systemd unit that opens those ports at the host on every boot — see the "Configuration Notes" below.

### 10. Write `.env.production`

_Why:_ it's where every setting is edited, and the scripts read it. The OAuth fields come later — they depend on the domain URL.

Create `.env.production` in the project root, readable only by you (`umask 077` first):

```
# Production environment
ADMIN_USERNAMES=your-github-username

# Persistence
STORE=firestore
# Omit if using the "(default)" database.
FIRESTORE_DATABASE_ID=<your-database-id>

# Session
SESSION_SECRET=<random-secret>

# Deployment
GCP_PROJECT_ID=<your-project-id>
GCP_REGION=us-central1
GCP_ZONE=us-central1-a
GCP_SERVICE_ACCOUNT=tcq-vm@<your-project-id>.iam.gserviceaccount.com
VM_NAME=tcq
CUSTOM_DOMAIN=<your-domain>
DEPLOY_GITHUB_REPO=<owner>/<repo>
BUDGET_MONTHLY_AMOUNT=1
ALERT_EMAIL=<your-email-address>
```

> **Premium users** aren't configured here. Admins manage them from the **Premium users** section of the home page's Admin tab once the service is running, and the list is persisted in Firestore (`app-settings/singleton`). On a new deployment it starts empty.

Generate a random session secret with:

```sh
head -c 32 /dev/urandom | base64 | tr -d '=/+' | head -c 40
```

### 11. Store the server's configuration in Secret Manager

_Why:_ the VM fetches its environment from here at every deploy, using its own service account, so secrets never pass through GitHub or the machine running the deploy. The secret holds exactly the server's environment: `NODE_ENV=production`, `PORT=3000`, `STORE`, `SESSION_SECRET`, and whichever of `FIRESTORE_DATABASE_ID`, `ADMIN_USERNAMES`, the OAuth settings (step 20), `OAUTH_CALLBACK_BASE_URL`, and `SENTRY_DSN` (step 22) you use — not the deployment settings. Only the VM's service account can read the values; the deployer service account (step 14) can see version numbers, so each deploy records which configuration it shipped, but not the values.

```sh
umask 077
cat > runtime.env <<'EOF'
NODE_ENV=production
PORT=3000
STORE=firestore
SESSION_SECRET=<random-secret>
ADMIN_USERNAMES=your-github-username
EOF

gcloud secrets create tcq-env --replication-policy=automatic
gcloud secrets versions add tcq-env --data-file=runtime.env
rm runtime.env

gcloud secrets add-iam-policy-binding tcq-env \
  --member="serviceAccount:tcq-vm@<your-project-id>.iam.gserviceaccount.com" \
  --role=roles/secretmanager.secretAccessor
```

### 12. Provision the VM

_Why:_ this creates the e2-micro VM running Container-Optimized OS, attaches the static IP, applies the `tcq-server` tag (so the firewall rule lets traffic through), and runs cloud-init on first boot to install three systemd units (`tcq`, `caddy`, and `tcq-firewall`) and the Caddyfile. The `tcq-firewall` unit opens 80/443 on the COS host firewall on every boot (the VPC rule from step 9 only gets traffic to the VM; without this unit the host drops it). The cloud-init contains no secrets: instance metadata is readable by anyone who can view the VM's settings, and by any process on it.

The metadata flags matter too: `google-logging-enabled` and `google-monitoring-enabled` wire up Cloud Logging and Cloud Monitoring with no agent install; `enable-oslogin` makes SSH access an IAM decision, which is how the deployer service account gets in without a stored key; and `enable-guest-attributes` lets the VM publish its SSH host keys so `gcloud compute ssh` can check them.

The simplest path is to let `scripts/setup.sh` do this — it generates the cloud-init from your `.env.production` and runs the right `gcloud compute instances create` invocation. The manual equivalent is to copy that command, and the output of its `generate_cloud_init` function, out of the script.

### 13. Configure DNS

_Why:_ Caddy needs DNS to resolve before it can complete the Let's Encrypt HTTP-01 challenge. The VM's `caddy` container retries until both ports are open and DNS is correct, so the order of "create VM" / "set up DNS" doesn't matter.

In your DNS provider, add an A record:

```
<your-domain>  →  <static-ip-from-step-8>
```

If you also want the apex domain or a different subdomain to work, add an A record for each.

### 14. Create the deployer service account

_Why:_ this is the identity the Deploy workflow acts as. The grants let it push images, SSH to this VM (with sudo, through OS Login), see the configuration secret's version numbers, and view, but not change, the rest of the project's Compute Engine resources. It can't create resources, change IAM, or read secret values.

```sh
gcloud iam service-accounts create tcq-deployer --display-name="TCQ deployer (GitHub Actions)"
DEPLOYER="serviceAccount:tcq-deployer@<your-project-id>.iam.gserviceaccount.com"

gcloud artifacts repositories add-iam-policy-binding tcq --location=us-central1 \
  --member="$DEPLOYER" --role=roles/artifactregistry.writer
gcloud compute instances add-iam-policy-binding tcq --zone=us-central1-a \
  --member="$DEPLOYER" --role=roles/compute.osAdminLogin
gcloud iam service-accounts add-iam-policy-binding tcq-vm@<your-project-id>.iam.gserviceaccount.com \
  --member="$DEPLOYER" --role=roles/iam.serviceAccountUser
gcloud projects add-iam-policy-binding <your-project-id> \
  --member="$DEPLOYER" --role=roles/compute.viewer
gcloud secrets add-iam-policy-binding tcq-env \
  --member="$DEPLOYER" --role=roles/secretmanager.viewer
```

`serviceAccountUser` on `tcq-vm` is required by OS Login for a VM that runs as a service account, and `compute.viewer` lets `gcloud compute ssh` look up the VM's address and OS Login settings.

### 15. Set up Workload Identity Federation

_Why:_ it lets the Deploy workflow act as the deployer service account without any stored key. GitHub gives each workflow job an identity token describing it; the provider below accepts a token only if all of these match, so a token from a fork, another branch, another workflow, or another trigger is refused by Google, whatever the GitHub-side settings say:

- `repository_id` and `repository_owner_id`: your repository, by numeric ID, which survives renames and can't be claimed by anyone else;
- `ref`: the job runs on `main`;
- `event_name`: the run was started by hand (`workflow_dispatch`);
- `environment`: the job uses the `production` environment;
- `workflow_ref`: the job is defined by `deploy.yml` on `main`.

```sh
gh api repos/<owner>/<repo> --jq '.full_name, .id, .owner.id'   # note the IDs
PROJECT_NUMBER="$(gcloud projects describe <your-project-id> --format='value(projectNumber)')"

gcloud iam workload-identity-pools create github --location=global --display-name="GitHub Actions"
gcloud iam workload-identity-pools providers create-oidc tcq-deploy \
  --workload-identity-pool=github --location=global \
  --display-name="GitHub Deploy workflow" \
  --issuer-uri="https://token.actions.githubusercontent.com" \
  --attribute-mapping="google.subject=assertion.sub,attribute.repository_id=assertion.repository_id,attribute.workflow_ref=assertion.workflow_ref" \
  --attribute-condition="assertion.repository_id == '<repo-id>' && assertion.repository_owner_id == '<owner-id>' && assertion.ref == 'refs/heads/main' && assertion.event_name == 'workflow_dispatch' && assertion.environment == 'production' && assertion.workflow_ref == '<owner>/<repo>/.github/workflows/deploy.yml@refs/heads/main'"

gcloud iam service-accounts add-iam-policy-binding tcq-deployer@<your-project-id>.iam.gserviceaccount.com \
  --role=roles/iam.workloadIdentityUser \
  --member="principalSet://iam.googleapis.com/projects/$PROJECT_NUMBER/locations/global/workloadIdentityPools/github/attribute.repository_id/<repo-id>"
```

The provider's resource name, `projects/<project-number>/locations/global/workloadIdentityPools/github/providers/tcq-deploy`, goes into `DEPLOY_CONFIG` in step 18.

### 16. Create a budget alert

_Why:_ a budget emails the billing account's admins when spending passes its thresholds, which is the earliest warning of abuse — a flood of traffic, or someone running up resources in the project. TCQ should run inside the always-free tier, so start with a very small amount and raise it as the service grows. It only alerts; it never stops anything.

```sh
gcloud billing budgets create --billing-account=<account-id> \
  --display-name="TCQ (<your-project-id>)" \
  --budget-amount=1USD \
  --filter-projects=projects/<your-project-id> \
  --threshold-rule=percent=0.5 \
  --threshold-rule=percent=1.0 \
  --threshold-rule=percent=1.0,basis=forecasted-spend
```

Use the billing account's currency in `--budget-amount`.

### 17. Set up email alerts

_Why:_ without them, nobody is told when the site is down or the server runs into an error. This is optional, and stays inside the free tier: each of Google's 6 locations requests the page every 5 minutes, which is about 54,000 requests a month of the 1 million that are free.

Create a notification channel with the address to email, and an uptime check:

```sh
gcloud beta monitoring channels create --project=<your-project-id> \
  --display-name="TCQ alerts" \
  --type=email \
  --channel-labels=email_address=<your-email-address>

gcloud monitoring uptime create TCQ --project=<your-project-id> \
  --resource-type=uptime-url \
  --resource-labels=host=<your-domain>,project_id=<your-project-id> \
  --protocol=https \
  --path=/api/health \
  --validate-ssl=true \
  --period=5 \
  --timeout=10
```

Each prints the name of what it created, which ends with the ID that the policies below need. The first policy alerts when 2 or more locations have been unable to load the page for 5 minutes, which a deploy or a reboot of the VM doesn't last. Save it as `down.json`:

```json
{
  "displayName": "TCQ is down",
  "severity": "CRITICAL",
  "combiner": "OR",
  "conditions": [
    {
      "displayName": "https://<your-domain> can't be reached",
      "conditionThreshold": {
        "filter": "metric.type=\"monitoring.googleapis.com/uptime_check/check_passed\" AND metric.label.check_id=\"<check-id>\" AND resource.type=\"uptime_url\"",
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
  "notificationChannels": ["projects/<your-project-id>/notificationChannels/<channel-id>"]
}
```

The second alerts when the server logs an error, at most once an hour for each kind. Save it as `error.json`:

```json
{
  "displayName": "TCQ logged an error",
  "severity": "ERROR",
  "documentation": {
    "mimeType": "text/markdown",
    "content": "The server logged `${log.extracted_label.message}`."
  },
  "combiner": "OR",
  "conditions": [
    {
      "displayName": "The server logged an error",
      "conditionMatchedLog": {
        "filter": "log_id(\"cos_containers\") AND jsonPayload.service=\"tcq\" AND severity>=ERROR AND NOT jsonPayload.message=\"http_request\"",
        "labelExtractors": { "message": "EXTRACT(jsonPayload.message)" }
      }
    }
  ],
  "alertStrategy": {
    "notificationRateLimit": { "period": "3600s" },
    "autoClose": "86400s"
  },
  "notificationChannels": ["projects/<your-project-id>/notificationChannels/<channel-id>"]
}
```

Then create both:

```sh
gcloud monitoring policies create --project=<your-project-id> --policy-from-file=down.json
gcloud monitoring policies create --project=<your-project-id> --policy-from-file=error.json
```

Until the first deploy, expect an email that TCQ is down, and another once it's up, which also shows that the alerts work.

### 18. Configure the repository on GitHub

_Why:_ the Deploy workflow needs to know where to deploy, and GitHub should refuse to run a deploy from anywhere but `main`. These are one-time settings in the repository's web UI (**Settings**):

1. **Environments → New environment**, named `production`. Under **Deployment branches and tags**, choose **Selected branches and tags** and add a rule for the branch `main`.
2. In that environment, add an **environment variable** named `DEPLOY_CONFIG` whose value is these lines:

   ```
   GCP_PROJECT_ID=<your-project-id>
   GCP_REGION=us-central1
   GCP_ZONE=us-central1-a
   VM_NAME=tcq
   CUSTOM_DOMAIN=<your-domain>
   GCP_WORKLOAD_IDENTITY_PROVIDER=projects/<project-number>/locations/global/workloadIdentityPools/github/providers/tcq-deploy
   GCP_DEPLOYER_SERVICE_ACCOUNT=tcq-deployer@<your-project-id>.iam.gserviceaccount.com
   ```

3. Recommended: **Rules → Rulesets → New branch ruleset**, named "Protect main", with enforcement **Active**, targeting the default branch, with **Restrict deletions** and **Block force pushes** enabled. Only commits on `main` can be deployed, and this keeps `main`'s history from being rewritten to put something else there.

No secrets go into GitHub.

### 19. First deploy (without OAuth)

_Why:_ OAuth needs the domain URL, which doesn't really work until the certificate is issued. Deploy once to confirm the TLS/reverse-proxy plumbing before wiring up auth.

In the repository's **Actions** tab, open **Deploy** and click **Run workflow**, leaving the commit blank.

Note that **mock auth does not run in production** — it's gated on a non-production environment so a misconfigured production deploy fails closed instead of auto-logging everyone in as an admin. The container sets `NODE_ENV=production`, so with no provider configured the login page will simply offer no way in. That's expected at this stage: visit `https://<your-domain>` to confirm Caddy has a valid cert and the TCQ login page renders. You'll be able to actually log in once you complete the OAuth steps below.

### 20. Register OAuth apps

_Why:_ this is the one step that can't be automated — none of the providers has an API for creating OAuth apps. Register at least one; the others are optional.

#### GitHub

Open a pre-filled registration form (substitute your domain):

```
https://github.com/settings/applications/new?oauth_application%5Bname%5D=TCQ&oauth_application%5Burl%5D=https%3A%2F%2F<your-domain>&oauth_application%5Bcallback_url%5D=https%3A%2F%2F<your-domain>%2Fauth%2Fgithub%2Fcallback
```

Click **Register application**, then generate a **Client Secret**. Note the **Client ID** and **Client Secret**.

If the pre-fill link doesn't work for you, register manually at [GitHub Developer Settings > OAuth Apps](https://github.com/settings/developers) with:

- **Application name:** `TCQ`
- **Homepage URL:** `https://<your-domain>`
- **Authorization callback URL:** `https://<your-domain>/auth/github/callback`

#### ORCID (optional)

_Why:_ enables "Sign in with ORCID". In your ORCID account → **Developer tools**, register a
**public API** client (free; requires a verified email). Set the redirect URI to
`https://<your-domain>/auth/orcid/callback`. Note the **Client ID** and **Client Secret**.
For testing, register a separate client on the [ORCID Sandbox](https://sandbox.orcid.org) and
set `ORCID_BASE_URL=https://sandbox.orcid.org`.

#### Discord (optional)

_Why:_ enables "Sign in with Discord". Open the
[Discord Developer Portal](https://discord.com/developers/applications) → **New Application**.
In the **OAuth2** section, note the **Client ID** and copy the **Client Secret**, then under
**OAuth2 → Redirects** add `https://<your-domain>/auth/discord/callback` exactly. Only the
`identify` scope is used (the email is not requested).

#### Google (optional)

_Why:_ enables "Sign in with Google". Open
[Google Cloud Console → Credentials](https://console.cloud.google.com/apis/credentials)
(configure the OAuth consent screen first if prompted), then **Create Credentials → OAuth
client ID → Application type: Web application**. Under **Authorised redirect URIs** add
`https://<your-domain>/auth/google/callback` exactly. Note the **Client ID** and **Client
Secret**. Only the OpenID Connect `openid email profile` scopes are used — no extra APIs to
enable.

#### Microsoft (optional)

_Why:_ enables "Sign in with Microsoft". Open the
[Microsoft Entra admin centre](https://entra.microsoft.com) → **Identity → Applications →
App registrations → New registration**. For supported account types choose **"Accounts in any
organizational directory and personal Microsoft accounts"** (matches the default `common`
tenant). Add a **Web** platform with redirect URI `https://<your-domain>/auth/microsoft/callback`
exactly, then under **Certificates & secrets** add a client secret. Note the **Application
(client) ID** and the secret **value**. Only the OpenID Connect `openid email profile` scopes
are used. To restrict sign-in to a single tenant, set `MICROSOFT_TENANT` to your tenant id and
pick the matching account type.

### 21. Redeploy with OAuth

_Why:_ the server reads provider credentials at boot, so they have to be in the configuration each deploy installs on the VM.

Add to `.env.production` (omit a provider's block, or leave both its keys empty, to keep it disabled — the setup script writes the keys empty for any provider you decline at the prompt, and treats empty keys as "deliberately disabled, don't ask again"; delete those empty lines to be re-prompted):

```
# GitHub OAuth
GITHUB_CLIENT_ID=<client-id>
GITHUB_CLIENT_SECRET=<client-secret>

# ORCID OAuth (optional)
ORCID_CLIENT_ID=<client-id>
ORCID_CLIENT_SECRET=<client-secret>
# ORCID_BASE_URL defaults to https://orcid.org; set to the sandbox for testing.

# Discord OAuth (optional)
DISCORD_CLIENT_ID=<client-id>
DISCORD_CLIENT_SECRET=<client-secret>

# Google OAuth (optional)
GOOGLE_CLIENT_ID=<client-id>
GOOGLE_CLIENT_SECRET=<client-secret>

# Microsoft OAuth (optional)
MICROSOFT_CLIENT_ID=<client-id>
MICROSOFT_CLIENT_SECRET=<client-secret>
# MICROSOFT_TENANT defaults to "common"; set a tenant id to restrict sign-in.

# OAuth callback base — each provider's callback is ${base}/<provider>/callback,
# so GitHub's is https://<your-domain>/auth/github/callback, ORCID's is
# https://<your-domain>/auth/orcid/callback, Discord's is
# https://<your-domain>/auth/discord/callback, Google's is
# https://<your-domain>/auth/google/callback, and Microsoft's is
# https://<your-domain>/auth/microsoft/callback (register those with each provider).
# Defaults to http://localhost:3000/auth in dev.
OAUTH_CALLBACK_BASE_URL=https://<your-domain>/auth
```

Then add the same lines (the server's settings only, as in step 11) as a new version of the `tcq-env` secret, and deploy again from the **Actions** tab. The server will now use real authentication.

### 22. Report browser errors to Sentry

_Why:_ an error in somebody's browser is in the server's log, but nobody is told of it, and its stack names only the built code. Sentry emails you about each new one, shows where in the source it was, and counts how many people it affects. This is optional, and its free plan is enough: the server sends at most 150 errors a day, of the 5,000 a month that the plan takes.

1. Sign up at [sentry.io](https://sentry.io/signup/). Choose where your data is stored carefully, as it can't be changed later.
2. Create a project for React. Skip its instructions for installing the SDK, which TCQ has already.
3. In the project's settings, under **Security & Privacy**, prevent the storing of IP addresses. Under **General**, check that **Enable JavaScript source fetching** is on, as Sentry reads the source maps from your site.
4. Check that the project has an alert that emails you about new issues.
5. Copy the project's DSN, which is under **Client Keys** in its settings, into `.env.production`:

   ```
   SENTRY_DSN=https://<public-key>@<host>/<project-id>
   ```

Then add the same line as a new version of the `tcq-env` secret, as in the last step, and deploy again. The DSN stays on the server, as anyone who has it can use up the project's quota.

## Deploying

### From GitHub

In the repository's **Actions** tab, open **Deploy** and click **Run workflow**. The form has three fields:

- **Commit** — the commit on `main` to deploy, as a full or abbreviated SHA. Leave it blank to deploy the tip of `main` as it was when the run started. Anything that isn't a commit on `main` is refused.
- **Ignore CI** — by default, a commit is deployed only once the CI workflow has passed for it on `main`. A deploy started while CI is still running, as it is right after merging, waits up to 30 minutes for it to finish, and fails if it doesn't pass. Tick this to deploy without checking, for example to roll back while a flaky test is failing, or to deploy a commit that was pushed together with newer ones (CI runs only for the newest commit of each push). The run's name and summary record that the check was skipped.
- **Rebuild** — rebuild the image even if one already exists for the commit (for example, to pick up a newer base image).

The workflow checks out the commit it was started on (so the deploy tooling is the latest, even when the commit being deployed is older, and is exactly what an approver saw), signs in to Google Cloud as the deployer service account, and runs `scripts/deploy.sh`, which:

1. Reuses the image already built for the commit, or builds one from exactly that commit's files (via `git archive`, never a working tree) and pushes it to Artifact Registry, tagged with the commit SHA.
2. Over SSH, has the VM fetch the latest version of the `tcq-env` secret with its own service account, pull the image by digest, write `/var/lib/tcq/env`, and restart `tcq.service`. Only the settings TCQ's server reads are installed, and the log names (without showing) any that changed since the previous deploy.
3. Waits until the new revision answers on the VM, and fails if it doesn't within 2 minutes. A failed deploy reports only the service's state and how to read its logs, never the logs themselves: the workflow's log is public, and the server logs users' requests. Anything that fails before the restart leaves the running version untouched.
4. Points the registry's `latest` tag at the image now running.

Each run's summary page records the commit, the image digest, whether it was built or reused, and the configuration version it deployed. Only one deploy runs at a time.

**Rolling back** is deploying an older commit: run the workflow with that commit's SHA. Its image is usually still in the registry, so the rollback runs exactly the image that ran before, with no rebuild. The registry keeps the 10 newest images, and anything from the past 30 days; older commits are rebuilt.

To see which commit is running, request `https://<your-domain>/api/version`. The Actions tab lists every deploy, named after the commit it was asked to deploy.

### From your machine

`scripts/deploy.sh` also runs locally, as a fallback (if GitHub Actions is unavailable, say):

```sh
./scripts/deploy.sh                # the tip of main
./scripts/deploy.sh 2326fb18       # a specific commit on main
./scripts/deploy.sh --rebuild 2326fb18
```

It reads the deployment settings from `.env.production`, uses your gcloud credentials, and asks before deploying. It needs Docker only when it has to build an image. Unlike the workflow, it doesn't check CI and leaves no record on GitHub, so prefer the workflow.

## Changing Configuration

Edit `.env.production`, run `./scripts/setup.sh`, then deploy. The setup script uploads the server's settings as a new version of the `tcq-env` secret, which the next deploy installs; and it tells you if GitHub's `DEPLOY_CONFIG` needs updating, printing the new value to paste. Before replacing a deployed configuration that differs from `.env.production`, it lists the settings that differ (by name only) and asks, so a change made directly to the secret (in the Cloud Console, say) isn't silently undone. Only the settings TCQ's server reads are stored and deployed; any other key in `.env.production` or the secret has no effect.

**Changing the domain** takes a few more steps, because the domain is also registered with DNS, Caddy, and each sign-in provider:

1. Point the new domain's A record at the VM's static IP.
2. Change `CUSTOM_DOMAIN` in `.env.production`.
3. Run `./scripts/setup.sh`. It updates the VM's Caddyfile and restarts Caddy, which then obtains a certificate for the new domain; points the email alerts at the new domain; offers to update `OAUTH_CALLBACK_BASE_URL` to match, listing the redirect URI each configured sign-in provider needs; and prints the new `DEPLOY_CONFIG`.
4. Update the redirect URI registered with each sign-in provider, and paste the new `DEPLOY_CONFIG` into the `production` environment on GitHub.
5. Deploy.

Changing `GCP_PROJECT_ID`, `GCP_REGION`, `GCP_ZONE`, or `VM_NAME` points the scripts at a different deployment altogether; the setup script would provision a new one rather than move the existing one.

**Stopping reports to Sentry.** Leave `SENTRY_DSN=` empty, run `./scripts/setup.sh`, and deploy. Errors in people's browsers are then only in the server's log.

**Changing the email alerts.** Change `ALERT_EMAIL` and run `./scripts/setup.sh` to have them sent somewhere else. The script writes both alert policies afresh each time, so an edit made in the Cloud Console lasts only until the next run: change `render_down_policy` or `render_error_policy` in the script instead. To silence them for a while, [snooze them](https://cloud.google.com/monitoring/alerts/manage-snooze) in the Console. To stop them, leave `ALERT_EMAIL=` empty, which keeps the script from setting them up again, and delete the policies in the Console.

### Restoring `.env.production`

Everything in `.env.production` also lives in the running deployment, so if you lose the file (or set up on a new machine), run `./scripts/setup.sh` without one. It restores the file instead of prompting: the deployment settings from GitHub's `DEPLOY_CONFIG` (if your `gh` token can read environment variables; otherwise it asks for them), the server's settings and secrets from the latest version of the `tcq-env` secret, the budget amount from the existing budget, and the address for alerts from their notification channel. Above all, it never generates a new `SESSION_SECRET` while one exists in Secret Manager, since that would sign everyone out.

The one thing that can't be restored is which sign-in providers you deliberately declined, or that you declined Sentry, since what you decline leaves nothing behind; the script asks about those again.

## Running Setup From a Different Machine

Deploys need no particular machine: they run on GitHub. To run `scripts/setup.sh` somewhere new (to change configuration, say):

1. Install and sign in to `gcloud` (`gcloud auth login`) and `gh` (`gh auth login`).
2. Clone the repository.
3. Run `./scripts/setup.sh`. Without a `.env.production`, it [restores one](#restoring-envproduction) from the deployment. Copying the file across over a secure channel works too (avoid pasting it into a chat client).

Setup needs broad rights on the project (Owner is simplest), since it manages IAM, service accounts, and the VM. To let someone [deploy from their machine](#from-your-machine) without that, grant them the same roles as the deployer service account (step 14 of the manual setup).

## Security Model

Deploying means running code on the VM, which can read all of TCQ's data, so the deploy path is locked down in layers:

- **Who can deploy.** Running the Deploy workflow needs write access to the repository. Before granting anyone write access, add yourself as a **required reviewer** on the `production` environment (**Settings → Environments → production**), so every deploy — including a re-run of an old one — waits for your approval, and require approved pull requests in the "Protect main" ruleset, so nobody can push straight to `main`. A run executes the scripts from the commit it was started on, so what you approve is what runs. `setup.sh` warns if anyone else has write access while deploys don't need approval.
- **What can deploy.** Google accepts an identity token only from `deploy.yml` on `main`, in a run started by hand that uses the `production` environment, from this repository (see step 15). A workflow on another branch, a fork, a pull request, or any other workflow in the repository can't obtain credentials, even if the GitHub-side settings are loosened. GitHub also refuses to start a `production` job outside `main`.
- **What gets deployed.** Only commits on `main` can be deployed, and the "Protect main" ruleset stops `main`'s history from being rewritten. Images are built from exactly the commit's files, the VM pulls them by digest, and third-party actions in the workflow are pinned to commit SHAs. CI runs with a read-only token, so nothing it runs can push to `main` or start a deploy.
- **What a deploy can reach.** The deployer service account can push images to the `tcq` repository, SSH to this one VM, and see the configuration secret's version numbers. It can't create resources, change IAM, or read secret values.
- **Where secrets live.** In Secret Manager, readable only by the VM's service account (and project owners). They never reach GitHub, the Actions runner, or the workflow's logs, which are public for a public repository.

The CI check before a deploy is a safety net, not a security boundary: anyone who can run the workflow can skip it, and the run records that they did.

**If the deploy path is ever compromised,** assume the VM and its images are too: recreate the VM (delete it and re-run `./scripts/setup.sh`), deploy with **Rebuild** ticked, since an existing image could have been replaced under its tag, and rotate the secrets — generate a new `SESSION_SECRET` (which signs everyone out) and new OAuth client secrets, update `.env.production`, run setup, and deploy. Rotating is also worth doing once if your VM predates secrets moving to Secret Manager, since they were stored in its instance metadata (and so in the project's audit logs).

Further hardening worth considering:

- Disable the default Compute Engine service account (`<project-number>-compute@developer.gserviceaccount.com`), which TCQ doesn't use and which has broad rights by default.
- Cap the project's Compute Engine CPU quota, so stolen credentials can't run up a large bill.
- Add a CAA record for your domain naming `letsencrypt.org`, and enable two-factor authentication with your domain registrar.
- Pin the `caddy:2-alpine` image in `scripts/setup.sh` to a digest. Like TCQ, Caddy runs with host networking, so it can obtain the VM's service-account credentials.

## SSH Access

For inspecting logs, debugging, or one-off operations:

```sh
gcloud compute ssh <VM_NAME> --zone=<GCP_ZONE>
```

The VM uses OS Login, so access is decided by IAM: project owners can SSH in with sudo, and anyone else needs `roles/compute.osAdminLogin` on the instance (and `roles/iam.serviceAccountUser` on `tcq-vm`). Your username on the VM is derived from your Google account. The setup and deploy scripts register your SSH key for 30 minutes at a time; the Deploy workflow uses short-lived OS Login certificates instead.

Useful commands once on the VM:

```sh
# Container logs (live tail)
sudo journalctl -u tcq.service -f
sudo journalctl -u caddy.service -f

# Restart a container manually
sudo systemctl restart tcq.service

# Confirm both containers are running
sudo docker ps
```

The same logs are also available in Cloud Logging — search for `log_id("cos_containers")`, which leaves out what the VM itself logs. Add `severity>=WARNING` to see only what went wrong.

## Configuration Notes

- **Container-Optimized OS** — the VM keeps the versions of the OS and Docker that it was created with, as COS has installed no updates by default since milestone 117. There are 2 ways to patch it:
  - Recreate the VM from the newest `cos-stable` image: delete it, re-run `./scripts/setup.sh`, and deploy. Nothing that matters is on its disk, as meetings are in Firestore and Caddy obtains a new certificate.
  - Have COS install updates, by setting `cos-update-strategy=update_enabled` in the VM's metadata. Each one takes effect only when the VM next reboots, which COS never does by itself, and both containers come back on boot. Updates stay within the VM's milestone, and a recreated VM needs the setting again.

    ```sh
    gcloud compute instances add-metadata tcq --zone=us-central1-a --metadata=cos-update-strategy=update_enabled
    ```
- **Caddyfile** — kept in step with `CUSTOM_DOMAIN` by `scripts/setup.sh` (see [Changing Configuration](#changing-configuration)). COS keeps changes to `/etc` in memory only, so cloud-init rewrites the Caddyfile and the systemd units from the VM's metadata at every boot, and `setup.sh` updates both together. An edit made on the VM itself is lost at the next reboot: for anything else (a second hostname, say), edit the `caddyfile` function in the script and re-run it.
- **Static IP** — `${VM_NAME}-ip` is reserved as a regional external address. Keep it attached to the VM; if you delete the VM without releasing the address, GCP charges a small idle-IP fee. Before releasing the address for good, remove the DNS record pointing at it, so it can't end up pointing at someone else's server.
- **Firewall** — setup opens only ports 80 and 443 (and only to VMs tagged `tcq-server`). SSH (port 22), which deploys use, is already open through the rules that come with the project's default network. Port 3000 is bound to `127.0.0.1` inside the VM and never reachable from the public internet; Caddy is the only thing talking to it. There are **two** firewall layers: the GCP VPC rule (`tcq-allow-http-https`) and the COS host firewall. COS defaults its host `iptables` INPUT chain to deny (only SSH, ICMP, and established connections), so the VPC rule alone leaves 80/443 dropped at the VM. The `tcq-firewall` systemd unit (installed by cloud-init) inserts the host `iptables` ACCEPT rule for 80/443 on every boot — re-applied each boot because runtime iptables changes don't survive a reboot. If HTTPS is unreachable but `gcloud compute instances list` shows the VM running with the right IP and tag, check this unit (`sudo systemctl status tcq-firewall` and `sudo iptables -L INPUT -nv`) before suspecting DNS or Caddy.
- **Firestore credentials** — the VM's attached service account has Firestore access via `roles/datastore.user`. No key file needed in production.
- **Server environment** — `/var/lib/tcq/env` on the VM, written by each deploy from the `tcq-env` secret. It lives under `/var/lib` because that survives reboots on COS, unlike `/etc`.
- **Images** — each deployed commit's image is tagged with its full SHA in Artifact Registry. `latest` names the image that's running: the VM's `tcq.service` runs its local `latest`, and the deploy script moves the registry's `latest` only after a deploy succeeds.
- **Configuration versions** — each run of the setup script that changes the server's settings adds a version to the `tcq-env` secret, keeping the 5 newest. Each deploy installs the latest version and records its number.
- **`GIT_SHA`** — the deploy writes the deployed commit's SHA to the server's environment. The server exposes it at `GET /api/version` (plain text, public) so monitoring tools can identify which commit is running. In development the variable is unset and the endpoint returns 204.
- **`K_REVISION`** — the deploy sets this to `${GIT_SHA}-<deploy-timestamp>`. Unlike `GIT_SHA`, this changes on every deploy even when the same commit is redeployed (e.g. after a configuration change). The server publishes it two ways: as `revision` in the JSON response from `GET /api/version` (`Accept: application/json`), and once per socket via the `server:revision` WebSocket event on join. Installing a deploy restarts the server, so every open meeting page reconnects. One that hears a revision other than the first it heard since it was loaded tells its user that a new version is available, and reloads after 10 seconds — that's how clients automatically pick up a redeploy without manual refresh. The deploy script also waits for the new `K_REVISION` to appear before declaring a deploy successful. The name `K_REVISION` is borrowed from Cloud Run (where the variable was auto-injected); on Compute Engine the deploy script generates it.
- **Pre-existing session documents** — Session docs written before TTL was enabled have no `expireAt` field, so the policy will not delete them. They are stale (the cookies themselves expired long ago) and can be deleted in one shot via the Firestore console, or left in place to be overwritten on next login under the same session ID.
- **Resource sizing** — `e2-micro` provides 2 shared vCPUs and 1 GB RAM. TCQ at 50–60 concurrent users uses well under both — Socket.IO message routing and the in-memory `MeetingState` are light. If you find yourself wanting more headroom (or more meetings concurrently), `e2-small` or `e2-medium` are drop-in replacements; change `--machine-type` in `ensure_vm` and recreate the VM. Note that anything bigger than `e2-micro` falls outside the always-free tier.
- **Single instance, no autoscaling** — there's exactly one VM. Meeting state lives in process memory, so a second instance would split clients across two divergent views of the queue, agenda, and log; with only one instance there is no "other" instance for any client to be routed to. If TCQ outgrows a single VM, the migration is to a load balancer + multiple VMs in a managed instance group, which requires moving the meeting store out of memory and is no longer free-tier.

## Checking Deployment Status

```sh
# Which commit is running
curl https://<your-domain>/api/version

# View the VM's external IP (should match your DNS A record)
gcloud compute instances describe <VM_NAME> --zone=<GCP_ZONE> \
  --format='value(networkInterfaces[0].accessConfigs[0].natIP)'

# Tail TCQ logs from your local machine
gcloud compute ssh <VM_NAME> --zone=<GCP_ZONE> --command='sudo journalctl -u tcq.service -n 100 --no-pager'

# Or via Cloud Logging, along with Caddy's, leaving out the polling of open home pages
gcloud logging read 'log_id("cos_containers") AND severity>=INFO' --limit=50 --format=json
```
