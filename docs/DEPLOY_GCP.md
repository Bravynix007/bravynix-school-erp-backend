# Deploying to Google Cloud Run (Mumbai)

The backend runs in the Google Cloud project `bravynix-school-erp` (the one Firebase uses), region `asia-south1`
(Mumbai), so the data stays in India (SDD NFR-09). Files stay in Cloudflare R2.

| Piece           | Cloud Run resource                       | Runs                                           |
| --------------- | ---------------------------------------- | ---------------------------------------------- |
| API             | service `api`, 1 vCPU, 1 GiB, 1 to N     | `node dist/main.js`                            |
| Background work | worker pool `worker`, exactly 1 instance | `node dist/worker.js`                          |
| Migrations      | job `migrate`, before every rollout      | `node dist/cli/migrate.js latest`              |
| Database        | Cloud SQL for PostgreSQL 16, Enterprise  | reached through the Cloud SQL connector socket |
| Secrets         | Secret Manager                           | read by Cloud Run at start                     |
| Images          | Artifact Registry repository `backend`   | pushed by the Deploy workflow                  |

`.github/workflows/deploy.yml` builds the image, runs the migrations, then rolls out the API and the worker. Start it
from the Actions tab (Deploy, Run workflow) on a commit of `main` that passed CI.

## Where production stands (24 December 2026)

The rest of this guide is the full setup. This table says what is in use; update it when that changes.

| Part                                                | State                                                                                                                                                  |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| API, worker, database, secrets, Deploy workflow     | Live. The newest successful Deploy run in the Actions tab shows which commit is running.                                                               |
| First Super Admin                                   | Made (step 3).                                                                                                                                         |
| Files                                               | Cloudflare R2, a public and a private bucket; public pictures come from `school-files.bravynix.com`. The worker's hourly sweep removes replaced files. |
| Mobile app                                          | An Android APK installed by hand, calling the API's `run.app` address. Not on the Play Store; iOS is paused.                                           |
| `api.<domain>` and a hosted website (steps 7 and 8) | On hold since 23 December 2026: no load balancer, no DNS record, `API_BEHIND_LOAD_BALANCER` unset.                                                     |

## One-time setup

Run these once, in Cloud Shell or a terminal signed in with `gcloud auth login` as a project owner. Values in
`<angle brackets>` are yours to choose.

### 1. Project, APIs and budget

```bash
gcloud config set project bravynix-school-erp
gcloud config set run/region asia-south1
gcloud services enable run.googleapis.com sqladmin.googleapis.com artifactregistry.googleapis.com \
  secretmanager.googleapis.com iamcredentials.googleapis.com sts.googleapis.com
gcloud artifacts repositories create backend --repository-format=docker --location=asia-south1
```

In the console, Billing, Budgets and alerts: add a monthly budget with alerts (for example at US$50, 100 and 200).

### 2. Database

```bash
gcloud sql instances create school-erp-db --database-version=POSTGRES_16 --edition=ENTERPRISE \
  --region=asia-south1 --tier=db-custom-1-3840 --storage-type=SSD --storage-size=20 \
  --storage-auto-increase --backup-start-time=20:30 --enable-point-in-time-recovery \
  --retained-backups-count=14 --retained-transaction-log-days=7 --deletion-protection \
  --retain-backups-on-delete --final-backup
# The migration user owns the schema; Cloud SQL makes it a cloudsqlsuperuser, which may create extensions.
gcloud sql users create erp_migrator --instance=school-erp-db --password='<migrator password>'
```

The instance keeps its public IP with no authorised networks: nothing reaches it except through the Cloud SQL
connector, which checks IAM and encrypts the connection. Its connection name, for `CLOUDSQL_INSTANCE` below, is
`bravynix-school-erp:asia-south1:school-erp-db`.

Then open Cloud SQL Studio (Cloud SQL, school-erp-db, Cloud SQL Studio), sign in to database `postgres` as
`erp_migrator` and run (the production version of `docker/postgres/init.sql`):

```sql
create database school_erp;
create role erp_app login password '<app password>' nobypassrls;
grant connect on database school_erp to erp_app;
```

`erp_app` is made in SQL, not with `gcloud sql users create`, so it is not a cloudsqlsuperuser and row-level
security applies to it.

### 3. Secrets

Each line makes one Secret Manager secret. Make every key fresh for production (`openssl rand -base64 32`); never
reuse the development values in `.env.example`.

```bash
add() { printf '%s' "$2" | gcloud secrets create "$1" --replication-policy=user-managed --locations=asia-south1 --data-file=-; }
SOCKET='host=/cloudsql/bravynix-school-erp:asia-south1:school-erp-db'
add database-url "postgresql://erp_app:<app password>@localhost/school_erp?$SOCKET"
add database-migration-url "postgresql://erp_migrator:<migrator password>@localhost/school_erp?$SOCKET"
add otp-hmac-secret "$(openssl rand -base64 48)"
add mfa-encryption-key "$(openssl rand -base64 32)"
add identity-encryption-key "$(openssl rand -base64 32)"
add identity-hmac-key "$(openssl rand -base64 32)"
openssl ecparam -name prime256v1 -genkey -noout | openssl pkcs8 -topk8 -nocrypt > jwt.pem
gcloud secrets create jwt-signing-key --replication-policy=user-managed --locations=asia-south1 --data-file=jwt.pem && rm jwt.pem
add smtp-url '<smtp://user:password@host:587>'
add r2-access-key-id '<new R2 access key id>'   # a key that may read and write both buckets (step 6)
add r2-secret-access-key '<new R2 secret>'
gcloud secrets create firebase-service-account --replication-policy=user-managed --locations=asia-south1 \
  --data-file=<path to the Firebase service-account JSON>
add gemini-api-key '<Gemini API key>'
```

Percent-encode any `@`, `:` or `/` in a database password. `identity-encryption-key` and `identity-hmac-key` cannot
be changed later without losing every stored Aadhaar number: keep a copy with the database backups.

#### The first Super Admin

Production's first Super Admin was made on 22 Dec 2026 through a one-time route, which has since been removed from the
code. Further Super Admins are added by an existing one in the console (PLT-13).

### 4. Service accounts

One account per resource, each with only what it needs, and one for GitHub to deploy with.

```bash
P=bravynix-school-erp
for sa in erp-api erp-worker erp-migrate erp-deployer; do gcloud iam service-accounts create $sa; done
for sa in erp-api erp-worker erp-migrate; do
  gcloud projects add-iam-policy-binding $P --member=serviceAccount:$sa@$P.iam.gserviceaccount.com --role=roles/cloudsql.client
done
for s in database-url otp-hmac-secret jwt-signing-key mfa-encryption-key identity-encryption-key identity-hmac-key \
  smtp-url r2-access-key-id r2-secret-access-key firebase-service-account gemini-api-key; do
  for sa in erp-api erp-worker; do
    gcloud secrets add-iam-policy-binding $s --member=serviceAccount:$sa@$P.iam.gserviceaccount.com --role=roles/secretmanager.secretAccessor
  done
done
gcloud secrets add-iam-policy-binding database-migration-url \
  --member=serviceAccount:erp-migrate@$P.iam.gserviceaccount.com --role=roles/secretmanager.secretAccessor
D=serviceAccount:erp-deployer@$P.iam.gserviceaccount.com
gcloud projects add-iam-policy-binding $P --member=$D --role=roles/run.admin
gcloud projects add-iam-policy-binding $P --member=$D --role=roles/artifactregistry.writer
for sa in erp-api erp-worker erp-migrate; do
  gcloud iam service-accounts add-iam-policy-binding $sa@$P.iam.gserviceaccount.com --member=$D --role=roles/iam.serviceAccountUser
done
```

### 5. GitHub sign-in without a key (Workload Identity Federation)

```bash
P=bravynix-school-erp
N=$(gcloud projects describe $P --format='value(projectNumber)')
gcloud iam workload-identity-pools create github --location=global
gcloud iam workload-identity-pools providers create-oidc backend --location=global --workload-identity-pool=github \
  --issuer-uri=https://token.actions.githubusercontent.com \
  --attribute-mapping=google.subject=assertion.sub,attribute.repository=assertion.repository \
  --attribute-condition="assertion.repository=='Bravynix007/bravynix-school-erp-backend' && assertion.ref=='refs/heads/main' && assertion.environment=='production'"
# The repository name is case-sensitive here; it must match GitHub exactly. Only a job of this repository that runs
# on `main` in the `production` environment (the Deploy workflow) gets the deployer's credentials: a run started on
# any other branch, or a workflow without that environment, is refused by Google.
gcloud iam service-accounts add-iam-policy-binding erp-deployer@$P.iam.gserviceaccount.com \
  --role=roles/iam.workloadIdentityUser \
  --member="principalSet://iam.googleapis.com/projects/$N/locations/global/workloadIdentityPools/github/attribute.repository/Bravynix007/bravynix-school-erp-backend"
echo "projects/$N/locations/global/workloadIdentityPools/github/providers/backend"   # GCP_WIF_PROVIDER
```

A provider made before 23 Dec 2026 checks the repository only. Bring it up to date with:

```bash
gcloud iam workload-identity-pools providers update-oidc backend --location=global --workload-identity-pool=github \
  --attribute-condition="assertion.repository=='Bravynix007/bravynix-school-erp-backend' && assertion.ref=='refs/heads/main' && assertion.environment=='production'"
```

### 6. GitHub environment

In the repository, Settings, Environments, add `production`. Under "Deployment branches and tags" choose
"Selected branches and tags" and add `main` only, so the environment refuses a run started on any other branch. Add
yourself as a required reviewer, so every deploy waits for your approval. Give it these variables:

| Variable                   | Value                                                                         |
| -------------------------- | ----------------------------------------------------------------------------- |
| `GCP_PROJECT_ID`           | `bravynix-school-erp`                                                         |
| `GCP_REGION`               | `asia-south1`                                                                 |
| `GCP_WIF_PROVIDER`         | the line printed at the end of step 5                                         |
| `GCP_DEPLOY_SA`            | `erp-deployer@bravynix-school-erp.iam.gserviceaccount.com`                    |
| `GCP_API_SA`               | `erp-api@bravynix-school-erp.iam.gserviceaccount.com`                         |
| `GCP_WORKER_SA`            | `erp-worker@bravynix-school-erp.iam.gserviceaccount.com`                      |
| `GCP_MIGRATE_SA`           | `erp-migrate@bravynix-school-erp.iam.gserviceaccount.com`                     |
| `CLOUDSQL_INSTANCE`        | `bravynix-school-erp:asia-south1:school-erp-db`                               |
| `API_MAX_INSTANCES`        | `6` (see Scaling)                                                             |
| `CORS_ORIGINS`             | the website's address, for example `https://app.<domain>`                     |
| `EMAIL_FROM`               | a verified sender, for example `BravyNix School ERP <no-reply@<domain>>`      |
| `R2_ENDPOINT`              | `https://<account-id>.r2.cloudflarestorage.com`                               |
| `R2_BUCKET`                | `bravynix-school-erp-prod-private`, for every file that needs a signed link   |
| `R2_PUBLIC_BUCKET`         | `bravynix-school-erp-prod-public`, for pictures anyone may see, such as logos |
| `R2_PUBLIC_BASE_URL`       | `https://school-files.bravynix.com`, the custom domain of the public bucket   |
| `RECEIPT_ISSUER_PHONE`     | the phone on BravyNix's receipts until saved in the console (see below)       |
| `RECEIPT_ISSUER_ADDRESS`   | the address on BravyNix's receipts until saved in the console (see below)     |
| `API_BEHIND_LOAD_BALANCER` | leave unset until step 7; `true` once `api.<domain>` serves the API           |

These are variables, not secrets: none of them is a key or password.

`RECEIPT_ISSUER_EMAIL`, `RECEIPT_ISSUER_PHONE` and `RECEIPT_ISSUER_ADDRESS` print only until a Super Admin saves the
receipt details in the console (Dues, Receipt details). From then the saved details print, and changing these variables
does nothing. Unset, a phone or address prints none.

Connect the custom domain to the public bucket only; the private one has no public address.

#### Repository settings

In each of the three repositories (backend, app, console), Settings:

- **Branches:** a rule for `main` that requires a pull request and the CI checks to pass before merging, and allows no
  force pushes. Set "Required approvals" to 0: GitHub ticks 1 when you add the pull request rule, and with one
  person working on the repository no pull request could then be merged. Then only tested code that went through a
  pull request reaches `main`, the one branch that can deploy.
- **Code security:** turn on Dependabot alerts and Dependabot security updates, so a known-vulnerable package raises
  an alert and a pull request. While a repository is public, also turn on secret scanning and push protection
  (free for public repositories), which stop a key from being pushed by mistake.

### 7. First deploy and the API's address

Run the Deploy workflow. When it finishes, `gcloud run services describe api --format='value(status.url)'` prints
the API's address.

The console needs the API at `api.<domain>` (step 8). Cloud Run's own domain mappings are not offered in
`asia-south1`, so a global external Application Load Balancer sits in front of the service. Its forwarding rule costs
about US$0.025 an hour (about US$18 a month) plus a small charge per GB the load balancer handles; the certificate, the
serverless endpoint group and the address while it is in use cost nothing. Firebase Hosting rewrites are not a cheaper
substitute: they pass on only a cookie named `__session`, so the console's refresh cookie would never reach the API.

Create the load balancer, with a Google-managed certificate and TLS 1.2 or newer:

```bash
gcloud services enable compute.googleapis.com
gcloud compute addresses create api-ip --global --ip-version=IPV4
gcloud compute network-endpoint-groups create api-neg --region=asia-south1 \
  --network-endpoint-type=serverless --cloud-run-service=api
gcloud compute backend-services create api-backend --global --load-balancing-scheme=EXTERNAL_MANAGED
gcloud compute backend-services add-backend api-backend --global \
  --network-endpoint-group=api-neg --network-endpoint-group-region=asia-south1
gcloud compute url-maps create api-lb --default-service=api-backend
gcloud compute ssl-certificates create api-cert --global --domains=api.<domain>
gcloud compute ssl-policies create api-tls --global --profile=MODERN --min-tls-version=1.2
gcloud compute target-https-proxies create api-https --url-map=api-lb --ssl-certificates=api-cert \
  --ssl-policy=api-tls
gcloud compute forwarding-rules create api-https --global --load-balancing-scheme=EXTERNAL_MANAGED \
  --address=api-ip --target-https-proxy=api-https --ports=443
gcloud compute addresses describe api-ip --global --format='value(address)'
```

In the domain's DNS (Cloudflare, DNS, Records), add an `A` record `api` with the address the last command printed, and
set it to **DNS only** (grey cloud). Proxied through Cloudflare, Google could not issue the certificate and the API would
see Cloudflare's addresses instead of the callers'. If the domain has CAA records, one must allow `pki.goog`. The
certificate turns `ACTIVE` within about an hour
(`gcloud compute ssl-certificates describe api-cert --global --format='value(managed.status)'`), and the load balancer
may take up to 30 minutes more to use it. Then `curl -i https://api.<domain>/health/ready` answers 200. Requests may
last up to the service's 300 seconds, as before: a serverless backend has no load balancer timeout of its own.

Until the switch in step 4 below, the API trusts one proxy hop, so everyone who comes through `api.<domain>` looks like
the load balancer and shares one rate limit (20 sign-in code requests and 300 refreshes a minute for all of them).
Keep that gap short and outside school hours. Then, in this order:

1. Build the mobile app and the console with `https://api.<domain>/v1`, and get the new app onto every phone in use:
   the switch cuts off builds that still use the `run.app` address at once.
2. Prove the hop count. Do section 8 first, so the console can sign in, then sign in to the console. The screens do not
   show the caller's address, but the sign-in session keeps it: in Cloud SQL Studio, on the app's database as
   `erp_migrator`, run

   ```sql
   select created_at, host(ip_address) from auth_sessions order by created_at desc limit 5;
   ```

   Your new sign-in must show the load balancer's address (the one `api-ip` printed above). If it shows anything else,
   stop here, because `TRUST_PROXY` 2 would then pick the wrong address.

3. Move the uptime check to the new address (`OPERATIONS.md`, section 1) and delete the old one, before the next step
   closes the `run.app` address it calls.
4. In the `production` environment, set `API_BEHIND_LOAD_BALANCER` to `true` and run the Deploy workflow. It sets
   `TRUST_PROXY` to `2`, because the load balancer adds its own address to `X-Forwarded-For` (with `1` every caller
   looks like the load balancer, as in step 2), and it closes the direct route
   (`--ingress=internal-and-cloud-load-balancing`), or a caller of the `run.app` address could fake their own.
5. Sign in again and run the same query: the newest row now shows your own address.

To go back, set `API_BEHIND_LOAD_BALANCER` to `false` and run the Deploy workflow: the `run.app` address opens again and
`TRUST_PROXY` returns to 1.

### 8. Let the website use the API and upload files

The website, which is the Super Admin console and the schools' web version, runs in a browser, so both the API and the
file store must name its address. Until they do, sign-in fails, or an upload stops with `NETWORK_ERROR`. The mobile
app needs neither.

The website and the API must also share one domain, for example `app.<domain>` and `api.<domain>`. The session
cookie is `SameSite=Strict`, so a website that calls the `run.app` address signs in but cannot renew its session: a
page reload signs the user out. Set up `api.<domain>` (step 7) and build the website with that address. The website
is static files; how to host it at `app.<domain>` is in the console repository's README, "Deploying".

1. Set `CORS_ORIGINS` (step 6) to the website's address and run the Deploy workflow.
2. In Cloudflare, for each of the two buckets, the public one (logos and pictures) and the private one (photos,
   documents and import files): R2, the bucket, Settings, CORS policy, add the policy below with the same address. It
   has no path and no slash at the end.

```json
[
  {
    "AllowedOrigins": ["https://app.<domain>"],
    "AllowedMethods": ["PUT"],
    "AllowedHeaders": ["content-type", "if-none-match"],
    "MaxAgeSeconds": 3600
  }
]
```

This does not open the bucket to uploads: each one still needs the short-lived signed address the API gives out.

## Scaling

- The API scales on traffic between 1 and `API_MAX_INSTANCES` instances; Cloud Run balances requests across them.
- Each instance holds up to `DATABASE_POOL_MAX` (10) database connections, and the worker another 10. Keep
  `API_MAX_INSTANCES x 10 + 10 + 2` (the migrate job) under the instance's `max_connections`: about 100 on
  `db-custom-1-3840`, so 6 at launch. Raise it with the database size.
- The worker stays at exactly one instance: its daily sweep and reminder runners remember "done today" in memory.
- A bigger database is a tier change (`gcloud sql instances patch school-erp-db --tier=...`); high availability is
  `--availability-type=REGIONAL`. Both restart the instance, so do them out of school hours.
- Cloud SQL Enterprise Plus offers managed connection pooling in transaction mode. The backend works with it,
  because tenant settings are set per transaction (`set_config(..., true)`), never per session.

## Alerts and recovery

Once the first deploy is live, set up the alerts and rehearse a restore: [`OPERATIONS.md`](OPERATIONS.md).

## Rolling back

Cloud Run keeps every revision. `gcloud run services update-traffic api --to-revisions=<revision>=100` moves the API
back; redeploy an older commit for the worker. Migrations only add (SDD 16.6), so the older code still runs on the
newer schema.

Migration 0087 rewrites the parents' read rules, and the application turns PostgreSQL's query compiler off from the
same release. An older revision running on the migrated database (between the migration and the new revision taking
traffic, or after rolling back past it) still works, but a parent's Home can take over a second on a large school.

If the Deploy workflow's migrate step fails with "deadlock detected" or "lock timeout", nothing has changed: the pending
migrations are one transaction, the workflow stops there and the old version keeps serving. Wait a minute and run Deploy
again. Deploy a migration that locks many tables (0087 locks fifteen) at a quiet hour.
