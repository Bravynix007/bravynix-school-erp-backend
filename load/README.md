# Load test

The busiest hour of a school morning, run with [k6](https://k6.io) against a copy of the stack filled with made-up
data. It records payments, attendance and marks, so it never runs against production.

| Level                       | Requests a second | Held for |
| --------------------------- | ----------------- | -------- |
| Busiest hour (SDD 4.4)      | 8                 | 3 min    |
| Its bursts, launch (NFR-02) | 25                | 4 min    |
| Headroom                    | 100               | 2 min    |

The mix, by share of requests: parents opening the app 76% (home, unread count, attendance, diary, fees), teacher home
7%, the office's student list and search 2%, attendance submitted 4%, marks saved 4%, payments taken 3%, Chat Buddy 2%
and sign-in renewed 2%, plus 15 sign-in codes a minute. The pass mark is 95% under 500 ms and under 1% failed, up to
25 a second (NFR-05), for all calls together and for each call by itself (a Chat Buddy answer may take 15 s); 100 a
second is measured, not judged.

## The data

`npm run load:seed` fills an empty database named `school_erp_load`, and nothing else: 20 Institutions of 750 students,
the first of 1,500, so 15,750 students (NFR-01 asks for 15,000) with a parent login each, 525 sections with a teacher
each, eight weeks of attendance and diary, fees and one exam paper a section. Each student also has an enrolment and
placement of the year before, as a school that has promoted once does. It also signs in the people the test uses and
writes their tokens to `load/data.json` (not committed). Seed a fresh database before every run: the tokens work once,
and attendance is taken once a day. `LOAD_INSTITUTIONS` and `LOAD_STUDENTS` (a school; the first has twice as many, up
to 1,500) change the size.

The data's current year is June 2026 to March 2027 (`LOAD_YEAR` in `src/seeds/load.ts`).

## On your own machine

With PostgreSQL up (`docker compose up -d`). Run the whole block again for every run: it starts the database afresh.

```bash
psql postgres://postgres:postgres@localhost:5432/postgres \
  -c 'drop database if exists school_erp_load' -c 'create database school_erp_load owner erp_migrator'
psql postgres://postgres:postgres@localhost:5432/school_erp_load \
  -c 'alter schema public owner to erp_migrator' -c 'grant connect on database school_erp_load to erp_app'

export DATABASE_URL=postgres://erp_app:erp_app@localhost:5432/school_erp_load
export DATABASE_MIGRATION_URL=postgres://erp_migrator:erp_migrator@localhost:5432/school_erp_load
export OTP_HMAC_SECRET=any-made-up-text-of-32-characters-or-more
export IDENTITY_ENCRYPTION_KEY=$(openssl rand -base64 32) IDENTITY_HMAC_KEY=$(openssl rand -base64 32)
npm run db:migrate && npm run load:seed && npm run build

# The API and the worker, in the background of the same terminal so they share the settings.
export NODE_ENV=test EMAIL_DRIVER=log PUSH_DRIVER=log AI_DRIVER=fake LOG_LEVEL=warn
node dist/main.js & node dist/worker.js &
curl -sf -o /dev/null --retry 60 --retry-delay 1 --retry-connrefused http://localhost:3000/health/ready

K6_NO_USAGE_REPORT=true k6 run load/k6.js
kill %1 %2
```

The report is printed and written to `load/results/summary.md`. `LEVELS=8:1m,25:1m` changes the levels; keep a run,
with its sign-in at the start, inside the 15 minutes an access token lasts.

### One large school

A new product has most of its rows in one or two schools, and the database then plans its queries differently: a list
that is quick among 20 schools can take seconds. So run the block a second time, in a new terminal, after:

```bash
export LOAD_INSTITUTIONS=1 LOAD_STUDENTS=1500 LEVELS=8:1m REPORT=load/results/one-school.md
```

## On a short-lived cloud copy

This is the run that counts, as it uses the real machine sizes. It costs money, so agree it first. Make it in the
production project but apart from production, and delete it the same day:

1. A Cloud SQL instance of the production size (`school-erp-load`, `DEPLOY_GCP.md` step 2, without backups), with
   database `school_erp_load` and the two users.
2. A Cloud Run service `api-load` and worker pool `worker-load` from the production image, with the production sizes and
   limits, their own secrets (never production's), `NODE_ENV=test`, `EMAIL_DRIVER=log`, `PUSH_DRIVER=log`,
   `AI_DRIVER=fake`.
3. A small virtual machine in `asia-south1` to run from: seed through the Cloud SQL Auth Proxy (which makes the
   database a local one), then `THIS_IS_A_COPY=1 BASE_URL=https://<api-load address> k6 run load/k6.js`. Then empty
   the database and do both again for one large school (above).
4. Delete the service, the worker pool, the instance, the secrets and the machine.

**What it costs.** About US$1 to 2 for half a day, at list prices seen in December 2026 (Mumbai's may differ a
little): the database about $0.07 an hour, the small machine about $0.10, and Cloud Run cents or nothing inside its free
allowance. Left running, the database alone is about $50 a month, so do step 4 the same day.

Note with the report: the instance sizes, `API_MAX_INSTANCES`, and the peaks of database CPU and connections from the
console.
