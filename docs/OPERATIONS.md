# Running production

Alerts, what to do when one fires, and getting the database back (SDD 15, 17). Production is set up as
[`DEPLOY_GCP.md`](DEPLOY_GCP.md) describes. Run the commands in Cloud Shell, signed in as an owner of the
project, with this once per session:

```bash
gcloud config set project bravynix-school-erp
gcloud config set run/region asia-south1
```

## 1. Set up the alerts, once

From a copy of this repository in Cloud Shell:

```bash
bash ops/monitoring/setup.sh <the email address for alerts>
```

It adds what is missing and leaves what is there, so it can be run again. It uses `gcloud beta`, which Cloud Shell
already has. To send alerts to more people, add their addresses in the console (Monitoring, Alerting, Edit
notification channels) and tick them on each policy.

| Alert                                | Fires when                                                                       |
| ------------------------------------ | -------------------------------------------------------------------------------- |
| ERP API is down                      | `/health/ready` fails from more than one region (the API or its database is out) |
| ERP API errors                       | more than 2% of requests, and at least 5, end in a 5xx over 5 minutes            |
| ERP worker has not swept for 2 hours | no "Sweep done" line from the worker for 2 hours (it sweeps every hour)          |
| ERP worker logged an error           | a sweep step, a job or a reminder run failed (at most one email an hour)         |
| ERP database CPU                     | above 80% for 15 minutes                                                         |
| ERP database storage                 | less than 20% free                                                               |
| ERP database connections             | more than 80 of the 100 connections `db-custom-1-3840` allows                    |

"Worker has not swept" may open right after the first setup, because the count starts then. It closes by itself at the
worker's next hourly sweep.

Cost: nothing expected at this size. One uptime check is well inside the free million runs a month, the log count is
inside the free allotment, and Google does not charge for alerting before September 2027.

Afterwards, check that Monitoring, Uptime checks shows the check passing. Run the setup again after the API moves to
`api.<domain>` (`API_HOST=api.<domain> bash ops/monitoring/setup.sh <email>`), and delete the old check and its "API is
down" policy. Do the same with `DB_INSTANCE=<name>` if the database instance is ever replaced.

Not covered yet, from SDD 17.3: slow responses, a waiting job queue, failing sign-in emails, AI spend and security
events. The monthly budget alerts are in `DEPLOY_GCP.md` step 1.

## 2. When an alert fires

Logs are in the console under Logging, Logs Explorer. Every request has one line with its request ID, route and status,
and no names, emails or bodies; `jsonPayload.req.id` finds the other lines of the same request.

| Alert                | Look at                                                                                               |
| -------------------- | ----------------------------------------------------------------------------------------------------- |
| API is down          | `curl -i <API address>/health/ready`. 503 means the database: check the instance is running           |
| API errors           | `resource.type="cloud_run_revision" AND resource.labels.service_name="api" AND jsonPayload.level>=50` |
| Worker (both alerts) | `resource.type="cloud_run_worker_pool" AND jsonPayload.level>=40`                                     |
| Database CPU         | Cloud SQL, school-erp-db, Query insights; a bigger tier is in `DEPLOY_GCP.md`, "Scaling"              |
| Database storage     | Storage grows by itself; find what grew before raising anything                                       |
| Database connections | `API_MAX_INSTANCES` against the limit (`DEPLOY_GCP.md`, "Scaling")                                    |

If the trouble began with a deploy, roll back first and investigate after (`DEPLOY_GCP.md`, "Rolling back").

## 3. Protect the database, once

Stops the instance from being deleted by mistake, and keeps its backups if it is deleted all the same (without this,
they go with it; the kept backups are charged as backup storage):

```bash
gcloud sql instances patch school-erp-db --deletion-protection --retain-backups-on-delete --final-backup
```

## 4. Restore drill, every quarter

Proves that a backup can be brought back, and how long it takes. The target is back within 4 hours, with at most
1 hour of data lost (NFR-04). The drill makes a second instance from a point in time and leaves production alone. It
costs what one more small instance costs for as long as it exists, so delete it the same day.

```bash
date -u                                                   # note when you start
AT=$(date -u -d '1 hour ago' +%Y-%m-%dT%H:%M:%SZ); echo $AT
gcloud sql instances clone school-erp-db school-erp-drill --point-in-time="$AT"
```

The command waits until the copy is ready; if it gives up waiting, `gcloud sql operations list
--instance=school-erp-drill` shows how far it is. Then open Cloud SQL Studio on `school-erp-drill`, sign in to database
`school_erp` as `erp_migrator` and run:

```sql
select (select name from schema_migrations order by name desc limit 1) as last_migration,
       (select count(*) from societies) as societies,
       (select count(*) from institutions) as institutions,
       (select max(last_used_at) from auth_sessions) as last_activity;
```

The counts should match production, and `last_activity` should be no later than the time printed for `AT`. Note the
time now (`date -u`), then delete the copy:

```bash
gcloud sql instances patch school-erp-drill --no-deletion-protection
gcloud sql instances delete school-erp-drill
```

Keep a line with the date, how long it took and what was wrong, if anything.

## 5. Restoring for real

Point-in-time restore reaches back 7 days (the transaction logs); the daily backups reach back 14. Encrypted Aadhaar
numbers need the same `identity-encryption-key` and `identity-hmac-key`, which Secret Manager keeps.

First stop new writes, so that nothing more is lost. The "API is down" alert fires while the API is closed.

```bash
gcloud run services update api --ingress=internal
gcloud run worker-pools update worker --instances=0
```

Restore into a new instance. For a moment within the last 7 days, choose the one just before the damage (UTC):

```bash
gcloud sql instances clone school-erp-db school-erp-restored --point-in-time=<YYYY-MM-DDTHH:MM:SSZ>
```

- **The zone is down**: add `--preferred-zone=<another zone, for example asia-south1-b>`.
- **The instance was deleted**: add `--source-instance-deletion-time=<when it was deleted>`. `gcloud sql backups list`
  (with no `--instance`) shows the backups that were kept and that time.
- **The moment is more than 7 days back**: only the daily backups are left. Make `school-erp-restored` with the
  `gcloud sql instances create` command of `DEPLOY_GCP.md` step 2 (with that name), then put a backup into it, which
  replaces everything the new instance holds:

  ```bash
  gcloud sql backups list --instance=school-erp-db
  gcloud sql backups restore <ID> --restore-instance=school-erp-restored --backup-instance=school-erp-db
  ```

Then choose one.

### Only some rows are wrong

Copy those rows from `school-erp-restored` back into `school-erp-db`. Row-level security hides most rows even from
`erp_migrator`, which owns the tables: a plain `select` answers with nothing and an insert is refused, so the rows look
lost when they are not. The owner may switch that off for itself, table by table. The app signs in as `erp_app`, which
stays bound by it throughout.

In Cloud Shell, start the Cloud SQL Auth Proxy for both instances (if `cloud-sql-proxy` is not found, install it first:
<https://docs.cloud.google.com/sql/docs/postgres/connect-auth-proxy>):

```bash
cloud-sql-proxy --port 5433 bravynix-school-erp:asia-south1:school-erp-restored &
cloud-sql-proxy --port 5434 bravynix-school-erp:asia-south1:school-erp-db &
read -rsp 'erp_migrator password: ' PGPASSWORD && export PGPASSWORD
FROM="host=localhost port=5433 dbname=school_erp user=erp_migrator"
TO="host=localhost port=5434 dbname=school_erp user=erp_migrator"

# copy_rows <table> <which rows>. Production changes in one transaction: all of it, or nothing.
copy_rows() {
  local table=$1 rows=$2 columns
  columns=$(psql "$FROM" -Atc "select string_agg(quote_ident(column_name), ',' order by ordinal_position)
    from information_schema.columns
    where table_schema = 'public' and table_name = '$table' and is_generated = 'NEVER'")
  # The copy is thrown away afterwards, so it can stay switched off there.
  psql "$FROM" -v ON_ERROR_STOP=1 -q -c "alter table $table no force row level security" \
    -c "\copy (select $columns from $table where $rows) to '$table.csv' csv"
  psql "$TO" -v ON_ERROR_STOP=1 <<SQL
begin;
alter table $table no force row level security;
\copy $table ($columns) from '$table.csv' csv
alter table $table force row level security;
commit;
SQL
}
```

Then call it once for each table, a parent before its children (a student before their enrolments, a fee account
before its receipts). For one student and one receipt:

```bash
copy_rows students "id = '<student id>'"
copy_rows fee_receipts "id = '<receipt id>'"
rm ./*.csv   # they hold personal data
```

`COPY 1` under each says one row went in; `COPY 0` says the condition matched nothing in the copy. A row that still
exists stops the insert with a duplicate key and changes nothing. Then check what the app works out from those rows,
such as a fee account's paid amount, and delete the copy as in the drill.

### The database is damaged or lost

Point the app at the new instance:

```bash
for secret in database-url database-migration-url; do
  gcloud secrets versions access latest --secret=$secret | sed 's|:school-erp-db|:school-erp-restored|' |
    gcloud secrets versions add $secret --data-file=-
done
```

In GitHub, set the `production` environment's `CLOUDSQL_INSTANCE` to
`bravynix-school-erp:asia-south1:school-erp-restored`. Check in the console that the new instance has daily backups,
point-in-time recovery and deletion protection (section 3). Notices queued before the chosen moment and sent after it
are sent again.

### Delete again what had been deleted

A restore to a moment before a Society was deleted brings its data back. Every deletion leaves a record outside the
database: `_purges/<society id>.json` in the private bucket, with who scheduled it and when. When the whole database was
restored, do this for each record whose `startedAt` is after the restored moment, before you run the Deploy workflow:

```bash
cloud-sql-proxy --port 5433 bravynix-school-erp:asia-south1:school-erp-restored &
read -rsp 'erp_migrator password: ' PGPASSWORD && export PGPASSWORD
psql "host=localhost port=5433 dbname=school_erp user=erp_migrator" -v ON_ERROR_STOP=1 <<'SQL'
begin;
select set_config('app.role_code', '1', true);
update societies
   set status = 0, deletion_status = 1, deletion_due_at = now(), deletion_reminded_at = now(),
       deletion_scheduled_at = '<scheduledAt>', deletion_scheduled_by = '<scheduledBy>'
 where id = '<societyId>' and deletion_status < 2;
commit;
SQL
```

`UPDATE 1` means the worker will delete it again, within 10 minutes of starting. `UPDATE 0` means the restored database
was already deleting it, and the worker goes on by itself. When only some rows were copied back, never copy rows of a
deleted Society.

### Then, either way

Run the Deploy workflow. It sets the worker back to one instance and opens the API again, through the load balancer
when `API_BEHIND_LOAD_BALANCER` is `true`. Then sign in and check a few records.

If the app now runs on the new instance, run `DB_INSTANCE=school-erp-restored bash ops/monitoring/setup.sh <email>` so
the database alerts watch it.
