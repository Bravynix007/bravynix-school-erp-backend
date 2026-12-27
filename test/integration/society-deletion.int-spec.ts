import { randomUUID } from 'node:crypto';
import { Kysely, PostgresDialect, sql, type Transaction } from 'kysely';
import request from 'supertest';
import { AuditService, PURGE_KEPT_ENTITY_TYPES } from '../../src/platform/audit/index.js';
import { DatabaseService } from '../../src/platform/database/index.js';
import { createPool } from '../../src/platform/database/database.service.js';
import { ExportRegistry } from '../../src/platform/exports/index.js';
import { ObjectStorage } from '../../src/platform/files/index.js';
import { BackgroundMailer } from '../../src/platform/identity/index.js';
import { JobRunner } from '../../src/platform/jobs/index.js';
import { SocietyDeletionRunner } from '../../src/platform/society-deletion/index.js';
import { SocietyDeletionRepository } from '../../src/platform/society-deletion/society-deletion.repository.js';
import { writeAcademicSeed } from '../../src/seeds/academic-seed.js';
import { writeAdmissionsSeed } from '../../src/seeds/admissions-seed.js';
import { writeAdsSeed } from '../../src/seeds/ads-seed.js';
import { writeAiSeed } from '../../src/seeds/ai-seed.js';
import { writeAnnouncementsSeed } from '../../src/seeds/announcements-seed.js';
import { writeAttendanceSeed } from '../../src/seeds/attendance-seed.js';
import { seededRateId, writeBillingSeed } from '../../src/seeds/billing-seed.js';
import { writeDiarySeed } from '../../src/seeds/diary-seed.js';
import { writeEventsSeed } from '../../src/seeds/events-seed.js';
import { writeExamsSeed } from '../../src/seeds/exams-seed.js';
import { writeFeesSeed } from '../../src/seeds/fees-seed.js';
import { writeFilesSeed } from '../../src/seeds/files-seed.js';
import { writeIdentitySeed } from '../../src/seeds/identity-seed.js';
import { writeNotificationsSeed } from '../../src/seeds/notifications-seed.js';
import { seededStudentId, writeStaffSeed, writeStudentSeed } from '../../src/seeds/people-seed.js';
import { writeTimetableSeed } from '../../src/seeds/timetable-seed.js';
import { institutions, personaByKey, societies } from '../../src/seeds/two-worlds.js';
import { superAdminToken } from '../support/admin-token.js';
import { apiCaller } from '../support/api.js';
import { readAuditRows } from '../support/audit-rows.js';
import * as blocks from '../support/blocks.js';
import { signInConsole, type Authenticator } from '../support/console-session.js';
import { freshDatabase } from '../support/fresh-database.js';
import { changeJobs, readJobs } from '../support/job-rows.js';
import { clearLoginState } from '../support/login-state.js';
import { signInMobile } from '../support/sessions.js';
import { createTestApp, type TestApp } from '../support/test-app.js';

const migrationUrl = process.env.TEST_DATABASE_MIGRATION_URL!;
const superAdmin = personaByKey('SA1');
const [a, b] = societies;
const [a1, a2, b1] = institutions;
const DAY_MS = 86_400_000;

/** The tables whose rows of a deleted Society stay; every other tenant table is emptied of them. */
const STAYING = ['audit_logs', 'institution_price_rates', 'institutions', 'jobs', 'platform_dues'];

/** The tables a purge deletes a person's rows from that hold no `society_id`. */
const ACCOUNT_TABLES = ['auth_sessions', 'push_devices', 'otp_challenges', 'idempotency_keys'];
/** Every table with a person's own rows, which go when the account does. */
const OWN_TABLES = [
  ...ACCOUNT_TABLES,
  'checklists',
  'inbox_items',
  'notification_preferences',
  'personal_notes',
];

/** Thrown to end the transaction that read past row-level security. */
class Rollback extends Error {}

/** An Owner's grant, past or present, in a seat the seed leaves free. */
const ownerGrant = (key: string, societyId: string, revoked: boolean) =>
  sql`insert into role_assignments (user_id, role_code, society_id, seat_no, revoked_at)
      values (${personaByKey(key).id}, 2, ${societyId}, 3, ${revoked ? sql`now()` : null})`;

/** The proof that the Institution's due was paid, which goes with the Society though the due stays. */
const proofKeyOf = (institution: (typeof institutions)[number], societyId: string) =>
  `${societyId}/${institution.id}/15/proof`;

/** The object the files seed names for an Institution's one upload. */
const keyOf = (institution: (typeof institutions)[number], societyId: string) =>
  `${societyId}/${institution.id}/3/seeded`;

const counts = (rows: Map<string, string[]>) =>
  Object.fromEntries([...rows].map(([table, found]) => [table, found.length]));

/** A path under Society A. */
const path = (rest: string) => `/v1/platform/societies/${a!.id}${rest}`;

/**
 * Deleting a departed Society (PLT-61 to PLT-64; API design 10.4m; DDD 14.4) on the two worlds: Society A is
 * scheduled, waits 30 days and is purged by the worker, while Society B stays exactly as it was. The purge cannot be
 * undone, so this file starts from an empty database and leaves one.
 */
describe('deleting a departed Society', () => {
  let ownerDb: Kysely<unknown>;
  let t: TestApp;
  let api: ReturnType<typeof apiCaller>;
  let jobs: JobRunner;
  let deletions: SocietyDeletionRunner;
  let storage: ObjectStorage;
  let authenticator: Authenticator;
  let admin: string;

  const owners = ['SO-A1', 'SO-A2', 'SO-A3'].map((key) => personaByKey(key).email);
  /** The tables that name a Society or an Institution, as the database has them. */
  const tenantTables = async () => {
    const { rows } = await sql<{ name: string; bySociety: boolean }>`
      select c.relname as name, bool_or(x.attname = 'society_id') as "bySociety"
        from pg_class c
        join pg_namespace n on n.oid = c.relnamespace
        join pg_attribute x on x.attrelid = c.oid and x.attname in ('society_id', 'institution_id')
             and not x.attisdropped
       where n.nspname = 'public' and c.relkind in ('r', 'p') and not c.relispartition
       group by c.relname
       order by c.relname
    `.execute(ownerDb);
    return rows;
  };

  /** Reads past row-level security as the owner of the tables, whose force is lifted until the rollback. */
  const pastPolicies = async <T>(
    tables: string[],
    read: (tx: Transaction<unknown>) => Promise<T>,
  ): Promise<T> => {
    let found: T | undefined;
    await expect(
      ownerDb.transaction().execute(async (tx) => {
        for (const name of tables) {
          await sql`alter table ${sql.table(name)} no force row level security`.execute(tx);
        }
        found = await read(tx);
        throw new Rollback();
      }),
    ).rejects.toBeInstanceOf(Rollback);
    return found!;
  };

  /** Every row of a Society in every tenant table, as text. */
  const rowsOf = async (societyId: string): Promise<Map<string, string[]>> => {
    const tables = await tenantTables();
    return pastPolicies(
      tables.map(({ name }) => name),
      async (tx) => {
        const found = new Map<string, string[]>();
        for (const { name, bySociety } of tables) {
          const where = bySociety
            ? sql`x.society_id = ${societyId}`
            : sql`x.institution_id in (select id from institutions where society_id = ${societyId})`;
          const { rows } = await sql<{ row: string }>`
            select x::text as row from ${sql.table(name)} x where ${where} order by 1
          `.execute(tx);
          found.set(
            name,
            rows.map(({ row }) => row),
          );
        }
        return found;
      },
    );
  };

  /** Deletes audit entries past the policies, with a purge setting of the caller's choosing: the trigger alone answers. */
  const removeEntries = (setting: string, value: string, which: ReturnType<typeof sql>) =>
    pastPolicies(['audit_logs'], async (tx) => {
      await sql`select set_config(${setting}, ${value}, true)`.execute(tx);
      await sql`delete from audit_logs where ${which}`.execute(tx);
    });

  /** How many rows each table of an account's own holds, whoever's they are. */
  const rowsPerTable = () =>
    pastPolicies(OWN_TABLES, async (tx) => {
      const found: Record<string, number> = {};
      for (const table of OWN_TABLES) {
        const { rows } = await sql<{ n: number }>`
          select count(*)::integer as n from ${sql.table(table)}
        `.execute(tx);
        found[table] = rows[0]!.n;
      }
      return found;
    });

  /** How many rows of its own a person has in each table that goes with an account. */
  const ownRows = (key: string) =>
    pastPolicies(OWN_TABLES, async (tx) => {
      const found: Record<string, number> = {};
      for (const table of OWN_TABLES) {
        // An inbox entry of a Society goes with its rows; one of no Society only with the account.
        const where = table === 'inbox_items' ? sql`and society_id is null` : sql``;
        const { rows } = await sql<{ n: number }>`
          select count(*)::integer as n from ${sql.table(table)}
           where user_id = ${personaByKey(key).id} ${where}
        `.execute(tx);
        found[table] = rows[0]!.n;
      }
      return found;
    });

  /** Gives a person who has signed in something in every table that goes with an account. */
  const giveOwnRows = (key: string) => {
    const id = personaByKey(key).id;
    return ownerDb.transaction().execute(async (tx) => {
      await sql`select set_config('app.person_id', ${id}, true)`.execute(tx);
      // A session that names no Society, as a parent's does: it goes because the account does.
      await sql`
        insert into auth_sessions (user_id, client_type, idle_expires_at)
        values (${id}, 1, now() + interval '1 day')`.execute(tx);
      await sql`
        insert into personal_notes (id, user_id, content) values (${randomUUID()}, ${id}, 'Mine')`.execute(
        tx,
      );
      await sql`
        insert into checklists (id, user_id, title) values (${randomUUID()}, ${id}, 'Mine')`.execute(
        tx,
      );
      await sql`
        insert into inbox_items (user_id, category, inbox_tab, title, body, source_key)
        values (${id}, 1, 1, 'Mine', 'Mine', ${randomUUID()})`.execute(tx);
      await sql`
        insert into notification_preferences (user_id, category, push_enabled)
        values (${id}, 1, false)`.execute(tx);
      await sql`
        insert into push_devices (user_id, session_id, fcm_token, platform)
        select ${id}, s.id, ${randomUUID()}, 1 from auth_sessions s where s.user_id = ${id} limit 1`.execute(
        tx,
      );
      await sql`
        insert into otp_challenges (email_hmac, user_id, code_hmac, purpose, expires_at)
        values (sha256(${key}::bytea), ${id}, sha256('code'::bytea), 1, now() + interval '5 minutes')`.execute(
        tx,
      );
      await sql`
        insert into idempotency_keys
          (user_id, idempotency_key, operation, request_fingerprint, response_status, response_body,
           expires_at)
        values (${id}, ${randomUUID()}, 'TEST', sha256('request'::bytea), 200, '{}', now() + interval '1 day')`.execute(
        tx,
      );
      await sql`
        update users set country_code = '91', phone_number = '9000000001' where id = ${id}`.execute(
        tx,
      );
    });
  };

  /** The audit entries of no Society that are these people's: what they did, and what was done to them. */
  const accountLog = (keys: string[]) => {
    const ids = sql.join(keys.map((key) => personaByKey(key).id));
    return readAuditRows<{ action: string }>(
      ownerDb,
      sql`society_id is null and (actor_user_id in (${ids})
                                  or (entity_type = 'user' and entity_id in (${ids})))`,
    );
  };

  /** Changes rows as Super Admin, whose row-level security binds the table owner too. */
  const asSuperAdmin = (change: ReturnType<typeof sql>) =>
    ownerDb.transaction().execute(async (tx) => {
      await sql`select set_config('app.role_code', '1', true)`.execute(tx);
      return change.execute(tx);
    });

  const user = async (key: string) =>
    (
      await sql<{ email: string; first_name: string | null; account_status: number }>`
        select email, first_name, account_status from users where id = ${personaByKey(key).id}
      `.execute(ownerDb)
    ).rows[0]!;

  const drain = async () => {
    while (await jobs.runNext()) {
      // the worker drains the queue
    }
  };
  /** One look of the deletion watch, and the mail it sends. */
  const watch = async () => {
    await deletions.tick();
    await t.app.get(BackgroundMailer).flush();
  };
  /** Moves the clock on and signs the Super Admin in again, whose session would have ended. */
  const passDays = async (days: number) => {
    t.clock.advance(days * DAY_MS);
    admin = await superAdminToken(t, ownerDb, superAdmin.id);
  };
  /** An authenticator code of a later step than the last one used. */
  const freshCode = () => {
    t.clock.advance(31_000);
    return authenticator.code(t.clock.now());
  };

  const society = async () =>
    (await api('get', path(''), admin)).body.data as unknown as Record<string, unknown> & {
      version: number;
    };
  const preview = () => api('get', path('/deletion-preview'), admin);
  const state = () => api('get', path('/deletion'), admin);
  const cancel = () => api('delete', path('/deletion'), admin);
  const schedule = async (changes: object = {}) =>
    api('post', path('/deletion'), admin, {
      confirmName: ' society a ',
      totpCode: freshCode(),
      skippedExports: [{ institutionId: a2!.id, reason: 'It never had students' }],
      version: (await society()).version,
      ...changes,
    });

  beforeAll(async () => {
    await freshDatabase(migrationUrl);
    ownerDb = new Kysely({
      dialect: new PostgresDialect({ pool: createPool(migrationUrl, 2, 30_000) }),
    });
    for (const write of [
      writeIdentitySeed,
      writeBillingSeed,
      writeAcademicSeed,
      writeFilesSeed,
      writeStaffSeed,
      writeStudentSeed,
      writeNotificationsSeed,
      writeEventsSeed,
      writeTimetableSeed,
      writeAttendanceSeed,
      writeDiarySeed,
      writeExamsSeed,
      writeFeesSeed,
      writeAdsSeed,
      writeAdmissionsSeed,
      writeAnnouncementsSeed,
      writeAiSeed,
    ]) {
      await write(ownerDb);
    }
    await clearLoginState(ownerDb);
    t = await createTestApp();
    api = apiCaller(t);
    jobs = t.app.get(JobRunner);
    deletions = t.app.get(SocietyDeletionRunner);
    storage = t.app.get(ObjectStorage);

    // What no seed writes: a block, a due, the counters, a question in hand, a cap notice and the audit history.
    for (const institution of [a1!, b1!]) {
      const societyId = institution.society === 'A' ? a!.id : b!.id;
      await blocks.setBlock(ownerDb, societyId, null, 1, true);
      await asSuperAdmin(sql`
        insert into platform_dues
          (society_id, institution_id, invoice_no, period_start_date, period_end_date,
           student_count_auto, student_count, student_count_note, price_rate_id,
           rate_per_student_amount, base_amount, total_amount, due_status, paid_date, payment_mode,
           created_by)
        values (${societyId}, ${institution.id}, ${`DEL/${institution.key}`}, '2026-04-01', '2027-03-31', 0, 10,
          'Counted', ${seededRateId(institution.key)}, '50.00', '500.00', '500.00', 2, '2026-05-10', 3,
          ${superAdmin.id})`);
      await t.app
        .get(DatabaseService)
        .transaction(
          { personId: superAdmin.id, roleCode: 1, societyId, institutionIds: [institution.id] },
          async (tx) => {
            const due = await tx
              .selectFrom('platform_dues')
              .select('id')
              .where('institution_id', '=', institution.id)
              .executeTakeFirstOrThrow();
            const fileId = randomUUID();
            await sql`
              insert into files
                (id, society_id, institution_id, storage_bucket, object_key, purpose, content_type,
                 size_bytes, file_status, confirmed_at)
              values (${fileId}, ${societyId}, ${institution.id}, 1,
                ${proofKeyOf(institution, societyId)}, 15, 'application/pdf', 5, 2, now())
            `.execute(tx);
            await tx
              .insertInto('platform_due_proofs')
              .values({
                created_by: superAdmin.id,
                society_id: societyId,
                institution_id: institution.id,
                due_id: due.id,
                file_id: fileId,
              })
              .execute();
          },
        );
      await storage.store(
        proofKeyOf(institution, societyId),
        Buffer.from('proof'),
        'application/pdf',
      );
      await asSuperAdmin(sql`
        insert into number_sequences (sequence_type, society_id, institution_id, period_key, prefix)
        values (1, ${societyId}, ${institution.id}, 'del-test', 'R/')`);
      await asSuperAdmin(sql`
        insert into ai_question_reservations (id, expires_at, society_id, institution_id, student_id, user_id)
        values (${randomUUID()}, now(), ${societyId}, ${institution.id}, ${randomUUID()}, ${superAdmin.id})`);
      await asSuperAdmin(sql`
        insert into ai_cap_notices (institution_id, month_start, level, society_id)
        values (${institution.id}, '2026-06-01', 80, ${societyId})`);
      await t.app
        .get(DatabaseService)
        .transaction(
          { personId: superAdmin.id, roleCode: 2, societyId, institutionIds: [institution.id] },
          (tx) =>
            t.app.get(AuditService).record(tx, {
              action: 'students.update',
              societyId,
              institutionId: institution.id,
              entityType: 'student',
              entityId: randomUUID(),
            }),
        );
      // An Owner's own entry about the Society: of a kind BravyNix keeps, but not written by BravyNix.
      const ownerKey = institution.society === 'A' ? 'SO-A1' : 'SO-B1';
      await t.app
        .get(DatabaseService)
        .transaction({ personId: personaByKey(ownerKey).id, roleCode: 2, societyId }, (tx) =>
          t.app.get(AuditService).record(tx, {
            action: 'societies.update',
            societyId,
            institutionId: null,
            entityType: 'society',
            entityId: societyId,
            actor: { userId: personaByKey(ownerKey).id, roleCode: 2, displayName: 'Owner' },
          }),
        );
      await storage.store(keyOf(institution, societyId), Buffer.from('photo'), 'image/jpeg');
    }

    // Sign-ins and an action on a person, which belong to no Society.
    for (const key of ['P-A1-one', 'T-A1-assigned', 'P-cross']) {
      await signInMobile(t, personaByKey(key).email);
    }
    await t.app.get(DatabaseService).transaction({ personId: superAdmin.id, roleCode: 1 }, (tx) =>
      t.app.get(AuditService).record(tx, {
        action: 'users.update',
        societyId: null,
        institutionId: null,
        entityType: 'user',
        entityId: personaByKey('SO-A1').id,
      }),
    );
    authenticator = (await signInConsole(t, superAdmin.email)).authenticator;
    admin = await superAdminToken(t, ownerDb, superAdmin.id);
    await drain();
  });

  afterAll(async () => {
    await t.close();
    await ownerDb.destroy();
    await freshDatabase(migrationUrl);
  });

  it('has a purge rule, and for a delete a way to reach the rows, for every tenant table', async () => {
    const rules = t.app.get(ExportRegistry).purgeRules();
    const tables = (await tenantTables()).map(({ name }) => name);
    expect(tables.filter((name) => !rules.has(name))).toEqual([]);

    const tablesOf = (rule: string) => tables.filter((name) => rules.get(name) === rule);
    expect(tablesOf('keep')).toEqual(['institution_price_rates', 'platform_dues']);
    expect(tablesOf('trim')).toEqual(['audit_logs']);
    expect(tablesOf('tombstone')).toEqual(['institutions']);

    // Where a table guards its rows, the purge needs a policy to reach them; the owner of the tables is bound too.
    const { rows } = await sql<{ table: string }>`
      select c.relname as table from pg_class c join pg_namespace n on n.oid = c.relnamespace
       where n.nspname = 'public' and c.relrowsecurity and not exists (
         select 1 from pg_policies p
          where p.schemaname = 'public' and p.tablename = c.relname and p.policyname = c.relname || '_purger'
       )
    `.execute(ownerDb);
    const unreachable = new Set(rows.map((row) => row.table));
    expect(
      [...tablesOf('delete'), ...tablesOf('trim')].filter((name) => unreachable.has(name)),
    ).toEqual([]);
  });

  it('has an index on the child side of every foreign key into a table a purge deletes from', async () => {
    const rules = t.app.get(ExportRegistry).purgeRules();
    const purged = (await tenantTables())
      .map(({ name }) => name)
      .filter((name) => rules.get(name) === 'delete')
      .concat(ACCOUNT_TABLES);
    // An index serves a key when the column naming the row is among its leading columns that the key has.
    const { rows } = await sql<{ child: string; columns: string }>`
      with key as (
        select c.conrelid, array(
                 select a.attname::text from unnest(c.conkey) with ordinality k(number, place)
                   join pg_attribute a on a.attrelid = c.conrelid and a.attnum = k.number
                  order by k.place) as columns
          from pg_constraint c
         where c.contype = 'f' and c.conparentid = 0
           and c.confrelid::regclass::text in (${sql.join(purged)})
      ), index_of as (
        select i.indrelid, array(
                 select coalesce(a.attname::text, '')
                   from unnest(i.indkey::int2[]) with ordinality k(number, place)
                   left join pg_attribute a on a.attrelid = i.indrelid and a.attnum = k.number
                  order by k.place) as columns
          from pg_index i
         where i.indisvalid
           and coalesce(pg_get_expr(i.indpred, i.indrelid) ~ '^\\(\\w+ IS NOT NULL\\)$', true)
      )
      select key.conrelid::regclass::text as child, array_to_string(key.columns, ',') as columns
        from key
       where not exists (
         select 1 from index_of x
          where x.indrelid = key.conrelid
            and x.columns[1 : coalesce(
                  (select min(u.place) - 1 from unnest(x.columns) with ordinality u(name, place)
                    where u.name <> all(key.columns)),
                  cardinality(x.columns))]
                @> array[coalesce(
                  (select u.name from unnest(key.columns) with ordinality u(name, place)
                    where u.name not in ('society_id', 'institution_id') order by u.place limit 1),
                  key.columns[1])]
       )
       order by 1, 2
    `.execute(ownerDb);
    expect(rows).toEqual([]);
  });

  it('is only for a deactivated Society (409 INVALID_STATE)', async () => {
    for (const res of [await preview(), await schedule(), await cancel()]) {
      expect([res.status, res.body.code]).toEqual([409, 'INVALID_STATE']);
    }
    const res = await state();
    expect(res.body.data).toMatchObject({ deletionStatus: 0, deletionDueAt: null });
    expect((await api('delete', path(''), admin)).status).toBe(200);
  });

  it('PLT-61 shows what each Institution holds, and whose logins go and stay', async () => {
    const res = await preview();
    expect(res.status).toBe(200);
    const found = res.body.data as unknown as {
      institutions: Record<string, unknown>[];
      peopleRemoved: number;
      peopleKept: { id: string; reason: string }[];
    };
    expect(found.institutions.map((i) => i.id).toSorted()).toEqual([a1!.id, a2!.id]);
    const first = found.institutions.find((i) => i.id === a1!.id)!;
    expect(first).toMatchObject({ name: a1!.name, code: a1!.code });
    expect(first.files).toBeGreaterThan(0);
    expect(first.fileBytes).toBeGreaterThan(0);
    expect(first.students).toBeGreaterThan(0);
    expect(first.staff).toBeGreaterThan(0);
    expect(first.guardians).toBeGreaterThan(0);
    expect(first.latestExport).toBeNull();
    expect(found.peopleRemoved).toBeGreaterThan(0);
    expect(found.peopleKept).toContainEqual(
      expect.objectContaining({ id: personaByKey('P-cross').id, reason: 'other_society' }),
    );
    const kept = found.peopleKept.map((person) => person.id);
    expect(kept).not.toContain(personaByKey('SO-A1').id);
    expect(kept).not.toContain(personaByKey('P-A1-one').id);
  });

  it('does not keep a login for the sake of a Society that is being deleted too', async () => {
    const reason = async () =>
      (await ownerDb.transaction().execute(async (tx) => {
        const { rows } = await sql<{ kept_reason: number | null }>`
          select kept_reason from maintenance.society_accounts(${a!.id})
           where user_id = ${personaByKey('P-cross').id}
        `.execute(tx);
        return rows;
      }))![0]!.kept_reason;
    expect(await reason()).toBe(2);

    await expect(
      ownerDb.transaction().execute(async (tx) => {
        await sql`select set_config('app.role_code', '1', true)`.execute(tx);
        await sql`
          update societies
             set status = 0, deletion_status = 2, deletion_due_at = now(), deletion_scheduled_at = now(),
                 deletion_scheduled_by = ${superAdmin.id}, purge_started_at = now()
           where id = ${b!.id}
        `.execute(tx);
        const { rows } = await sql<{ kept_reason: number | null }>`
          select kept_reason from maintenance.society_accounts(${a!.id})
           where user_id = ${personaByKey('P-cross').id}
        `.execute(tx);
        expect(rows).toEqual([{ kept_reason: null }]);
        throw new Rollback();
      }),
    ).rejects.toBeInstanceOf(Rollback);
  });

  it('PLT-62 wants the name, an export or a reason for each Institution, and a fresh code', async () => {
    const mismatch = await schedule({ confirmName: 'Society B' });
    expect([mismatch.status, mismatch.body.code]).toEqual([422, 'CONFIRMATION_MISMATCH']);

    const missing = await schedule({ skippedExports: [] });
    expect([missing.status, missing.body.code]).toEqual([422, 'EXPORT_MISSING']);
    expect(JSON.stringify(missing.body)).toContain(a1!.name);
    expect(JSON.stringify(missing.body)).toContain(a2!.name);

    const elsewhere = await schedule({
      skippedExports: [{ institutionId: b1!.id, reason: 'Not ours' }],
    });
    expect([elsewhere.status, elsewhere.body.code]).toEqual([400, 'VALIDATION_FAILED']);

    // A1 is exported, so only A2 needs a reason.
    const run = await request(t.app.getHttpServer())
      .post(`/v1/platform/institutions/${a1!.id}/exports`)
      .set('Authorization', `Bearer ${admin}`)
      .set('Idempotency-Key', randomUUID())
      .send({});
    expect(run.status).toBe(202);
    await drain();

    const wrong = await schedule({ totpCode: '000000' });
    expect([wrong.status, wrong.body.code]).toEqual([422, 'MFA_INVALID']);
    const stale = await schedule({ version: 1 });
    expect([stale.status, stale.body.code]).toEqual([409, 'VERSION_CONFLICT']);
    expect((await state()).body.data).toMatchObject({ deletionStatus: 0 });
  });

  it('PLT-62 schedules 30 days out and tells the Owners; PLT-63 calls it off', async () => {
    t.email.clear();
    const res = await schedule();
    expect(res.status).toBe(200);
    // 2:30 AM in India on the 30th day after 1 June 2026.
    expect(res.body.data).toEqual({
      id: a!.id,
      deletionStatus: 1,
      deletionDueAt: '2026-06-30T21:00:00.000Z',
    });
    await t.app.get(BackgroundMailer).flush();
    for (const owner of owners) {
      expect(t.email.latest(owner, 'society-deletion-scheduled')).toBeDefined();
    }
    expect((await state()).body.data).toMatchObject({
      deletionStatus: 1,
      deletionDueAt: '2026-06-30T21:00:00.000Z',
      scheduledBy: { id: superAdmin.id },
      progress: null,
    });
    expect((await society()).deletionStatus).toBe(1);

    const again = await schedule();
    expect([again.status, again.body.code]).toEqual([409, 'INVALID_STATE']);
    const back = await api('post', path('/reactivate'), admin, {});
    expect([back.status, back.body.code]).toEqual([409, 'INVALID_STATE']);

    const cancelled = await cancel();
    expect(cancelled.status).toBe(200);
    expect(cancelled.body.data).toEqual({ id: a!.id, deletionStatus: 0 });
    await t.app.get(BackgroundMailer).flush();
    expect(t.email.latest(owners[0]!, 'society-deletion-cancelled')).toBeDefined();
    expect((await state()).body.data).toMatchObject({ deletionStatus: 0, deletionDueAt: null });
    expect((await cancel()).status).toBe(409);
  });

  it('reminds the Owners once, a week before, and deletes nothing until the day', async () => {
    expect((await schedule()).status).toBe(200);
    t.email.clear();
    await watch();
    expect(t.email.all()).toEqual([]);

    await passDays(24);
    await watch();
    await watch();
    expect(t.email.all().filter((m) => m.template === 'society-deletion-reminder')).toHaveLength(
      owners.length,
    );
    expect(await readJobs(ownerDb, a!.id, 'society.purge')).toEqual([]);
  });

  /** Runs one statement with Society A marked as given, and undoes everything. */
  const withSocietyMarked = (
    mark: { status: 1 | 2; dueInDays: number },
    statement: ReturnType<typeof sql>,
  ) =>
    ownerDb.transaction().execute(async (tx) => {
      await sql`select set_config('app.role_code', '1', true)`.execute(tx);
      await sql`
        update societies
           set deletion_status = ${mark.status},
               deletion_due_at = now() + make_interval(days => ${mark.dueInDays}),
               purge_started_at = case when ${mark.status} = 2 then now() end
         where id = ${a!.id}
      `.execute(tx);
      await statement.execute(tx);
      throw new Rollback();
    });

  it('lets nothing delete before the Society is Deleting and its wait is over', async () => {
    const destructive = [
      sql`select * from maintenance.society_files(${a!.id}, 1)`,
      sql`select maintenance.settle_society_files(${a!.id}, '{}'::uuid[])`,
      sql`select maintenance.purge_society_account_log(${a!.id}, 1, 0)`,
      sql`select maintenance.purge_society_accounts(${a!.id}, 0)`,
      sql`select maintenance.purge_society_rows(${a!.id}, 'students', 0)`,
      sql`select maintenance.purge_society_audit(${a!.id}, '{}'::text[], 0)`,
    ];
    for (const statement of destructive) {
      for (const mark of [
        { status: 1, dueInDays: -1 },
        { status: 2, dueInDays: 1 },
      ] as const) {
        await expect(withSocietyMarked(mark, statement)).rejects.toThrow(/is not being deleted/);
      }
      await expect(
        withSocietyMarked({ status: 2, dueInDays: -1 }, statement),
      ).rejects.toBeInstanceOf(Rollback);
    }
  });

  it('never deletes the tombstones, billing or the audit log as rows of a table', async () => {
    for (const table of [
      'societies',
      'institutions',
      'institution_price_rates',
      'platform_dues',
      'audit_logs',
    ]) {
      await expect(
        withSocietyMarked(
          { status: 2, dueInDays: -1 },
          sql`select maintenance.purge_society_rows(${a!.id}, ${table}, 1)`,
        ),
      ).rejects.toThrow(/are not purged/);
    }
  });

  it('keeps the audit log append-only for every other Society and person, whoever asks', async () => {
    await expect(
      removeEntries('app.purge_society_id', a!.id, sql`society_id = ${b!.id}`),
    ).rejects.toThrow(/append-only/);
    await expect(
      removeEntries(
        'app.purge_account_ids',
        personaByKey('P-A1-one').id,
        sql`society_id is null and actor_user_id = ${personaByKey('P-cross').id}`,
      ),
    ).rejects.toThrow(/append-only/);
  });

  it('keeps the login of a BravyNix admin and of anyone another Society has a grant or a record for', async () => {
    await expect(
      ownerDb.transaction().execute(async (tx) => {
        // A BravyNix admin who once was an Owner here; a parent here with a grant in B; a teacher of B once an
        // Owner here, whom only the staff record ties to B.
        await ownerGrant('SA1', a!.id, true).execute(tx);
        await ownerGrant('P-A1-one', b!.id, true).execute(tx);
        await ownerGrant('T-B1', a!.id, true).execute(tx);
        const { rows } = await sql<{ user_id: string; kept_reason: number | null }>`
          select user_id, kept_reason from maintenance.society_accounts(${a!.id})
           where user_id in (${sql.join(['SA1', 'P-A1-one', 'T-B1'].map((k) => personaByKey(k).id))})
        `.execute(tx);
        expect(new Map(rows.map((row) => [row.user_id, row.kept_reason]))).toEqual(
          new Map([
            [personaByKey('SA1').id, 1],
            [personaByKey('P-A1-one').id, 2],
            [personaByKey('T-B1').id, 2],
          ]),
        );
        throw new Rollback();
      }),
    ).rejects.toBeInstanceOf(Rollback);
  });

  it('purges on the day, goes on after a stop, and can no longer be cancelled once started', async () => {
    const before = await rowsOf(a!.id);
    const empty = (await tenantTables())
      .map(({ name }) => name)
      .filter((name) => before.get(name)!.length === 0);
    // A table the two worlds leave empty would make the check below vacuous: seed it here or in its seed.
    expect(empty).toEqual([]);
    const other = await rowsOf(b!.id);
    for (const key of ['P-A1-one', 'T-A1-assigned', 'SO-A1']) {
      expect((await accountLog([key])).length).toBeGreaterThan(0);
    }
    const keptLog = await accountLog(['P-cross', 'SO-B1']);
    expect(keptLog.length).toBeGreaterThan(0);
    for (const key of ['P-A1-one', 'P-cross']) {
      await giveOwnRows(key);
      for (const n of Object.values(await ownRows(key))) expect(n).toBeGreaterThan(0);
    }
    expect((await rowsOf(a!.id)).get('audit_logs')!.join()).toContain('societies.update');
    // Someone who stays, signed in with this Society selected.
    await sql`
      insert into auth_sessions (user_id, client_type, active_society_id, idle_expires_at)
      values (${personaByKey('P-cross').id}, 1, ${a!.id}, now() + interval '1 day')
    `.execute(ownerDb);

    await passDays(7);
    t.email.clear();
    const heldBefore = await rowsPerTable();
    const purge = t.app.get(SocietyDeletionRepository);
    const purgeRows = purge.purgeRows.bind(purge);
    let calls = 0;
    const stopping = vi.spyOn(purge, 'purgeRows').mockImplementation((...args) => {
      if (++calls === 20) throw new Error('The worker stopped');
      return purgeRows(...args);
    });
    await watch();
    await watch();
    expect(await readJobs(ownerDb, a!.id, 'society.purge')).toHaveLength(1);
    await drain();

    expect((await state()).body.data).toMatchObject({
      deletionStatus: 2,
      progress: { step: 'records', stepsDone: 3, stepsTotal: 6 },
    });
    const late = await cancel();
    expect([late.status, late.body.code]).toEqual([409, 'INVALID_STATE']);
    expect((await api('post', path('/reactivate'), admin, {})).status).toBe(409);

    stopping.mockRestore();
    await changeJobs(ownerDb, a!.id, sql`run_at = now()`);
    await drain();
    await t.app.get(BackgroundMailer).flush();
    expect(t.email.latest(owners[0]!, 'society-deletion-done')).toBeDefined();

    const after = await rowsOf(a!.id);
    expect(
      Object.entries(counts(after))
        .filter(([table, n]) => n > 0 && !STAYING.includes(table))
        .map(([table]) => table),
    ).toEqual([]);
    expect(after.get('institutions')).toHaveLength(2);
    expect(after.get('institution_price_rates')).toEqual(before.get('institution_price_rates'));
    expect(after.get('platform_dues')).toEqual(before.get('platform_dues'));
    expect(await readJobs(ownerDb, a!.id)).toEqual([
      expect.objectContaining({ kind: 'society.purge', job_status: 3 }),
    ]);

    // The other world is exactly as it was.
    expect(await rowsOf(b!.id)).toEqual(other);

    const entries = await readAuditRows<{
      action: string;
      entity_type: string | null;
      actor_role_code: number | null;
      new_values: { rows?: Record<string, number> } | null;
    }>(ownerDb, sql`society_id = ${a!.id}`);
    expect(
      entries.filter(
        (e) =>
          !PURGE_KEPT_ENTITY_TYPES.includes(e.entity_type ?? '') || (e.actor_role_code ?? 1) !== 1,
      ),
    ).toEqual([]);
    expect(entries.map((e) => e.action)).toEqual(
      expect.arrayContaining([
        'society.deactivate',
        'society.deletion_schedule',
        'society.deletion_cancel',
        'society.purge',
      ]),
    );
    // The counts add up across the stop.
    const [summary] = entries.filter((e) => e.action === 'society.purge');
    expect(summary!.new_values!.rows).toMatchObject({
      students: before.get('students')!.length,
      student_guardians: before.get('student_guardians')!.length,
      attendance_exceptions: before.get('attendance_exceptions')!.length,
    });
    // What went with the accounts is in them too, with what went with the Society.
    const heldAfter = await rowsPerTable();
    // The audit log drops any value named like a one-time code, so that table's count is not in the entry.
    for (const table of OWN_TABLES.filter((name) => name !== 'otp_challenges')) {
      expect([table, summary!.new_values!.rows![table] ?? 0]).toEqual([
        table,
        heldBefore[table]! - heldAfter[table]!,
      ]);
    }
  });

  it('removes everything of an ended account’s own, and leaves what a kept one has', async () => {
    // Read before the next test, which empties the sign-in tables to sign a parent in again.
    expect(await ownRows('P-A1-one')).toEqual(
      Object.fromEntries(OWN_TABLES.map((table) => [table, 0])),
    );
    const { rows } = await sql<{ phone_number: string | null; country_code: string | null }>`
      select phone_number, country_code from users where id = ${personaByKey('P-A1-one').id}
    `.execute(ownerDb);
    expect(rows).toEqual([{ phone_number: null, country_code: null }]);
    // The session of the parent who stays that had this Society selected is gone; the others are not.
    const { rows: selected } = await sql<{ n: number }>`
      select count(*)::integer as n from auth_sessions where active_society_id = ${a!.id}
    `.execute(ownerDb);
    expect(selected).toEqual([{ n: 0 }]);
    const kept = await ownRows('P-cross');
    for (const table of OWN_TABLES) {
      expect([table, kept[table]! > 0]).toEqual([table, true]);
    }
  });

  it('removes the files and the logins that were only the Society’s, and keeps the others', async () => {
    expect(await storage.read(keyOf(a1!, a!.id))).toBeNull();
    expect(await storage.read(keyOf(b1!, b!.id))).not.toBeNull();
    expect(await storage.read(proofKeyOf(a1!, a!.id))).toBeNull();
    expect(await storage.read(proofKeyOf(b1!, b!.id))).not.toBeNull();
    const record = await storage.read(`_purges/${a!.id}.json`);
    expect(JSON.parse(record!.toString())).toMatchObject({
      societyId: a!.id,
      institutionIds: expect.arrayContaining([a1!.id, a2!.id]),
      scheduledBy: superAdmin.id,
    });

    for (const key of ['SO-A1', 'P-A1-one', 'T-A1-assigned']) {
      expect(await user(key)).toEqual({
        email: `erased-${personaByKey(key).id}@invalid`,
        first_name: null,
        account_status: 0,
      });
    }
    expect((await user('SO-B1')).email).toBe(personaByKey('SO-B1').email);
    // The parent of a child in each world still signs in, and has the other child.
    await clearLoginState(ownerDb);
    const parent = await signInMobile(t, personaByKey('P-cross').email);
    expect(parent.contexts.map((c) => c.roleCode)).toEqual([5]);
    expect(parent.contexts[0]!.children!.map((child) => child.studentId)).toEqual([
      seededStudentId('C-cross-B1'),
    ]);
    admin = await superAdminToken(t, ownerDb, superAdmin.id);
  });

  it('removes the sign-ins of the people it ended, and keeps those of the others', async () => {
    expect(await accountLog(['P-A1-one', 'T-A1-assigned', 'SO-A1'])).toEqual([]);
    expect((await accountLog(['P-cross'])).length).toBeGreaterThan(0);
  });

  it('leaves a tombstone that only the deleted list and its own record show', async () => {
    const listed = async (query: string) =>
      (
        (await api('get', `/v1/platform/societies${query}`, admin)).body.data as unknown as {
          id: string;
        }[]
      ).map((s) => s.id);
    expect(await listed('')).toEqual([b!.id]);
    expect(await listed('?deleted=true')).toEqual([a!.id]);
    expect(await society()).toMatchObject({
      name: a!.name,
      code: 'A',
      status: 0,
      deletionStatus: 3,
      deletedAt: expect.any(String),
      email: null,
      description: null,
    });
    expect((await state()).body.data).toMatchObject({
      deletionStatus: 3,
      deletedAt: expect.any(String),
      progress: { step: null, stepsDone: 6, stepsTotal: 6 },
    });
    for (const res of [await preview(), await cancel()]) expect(res.status).toBe(409);
    expect((await api('get', `/v1/platform/institutions/${a1!.id}`, admin)).status).toBe(404);
  });

  it('gives no receipt for a paid due of the deleted Society, so no file is made for it again', async () => {
    const { rows } = await ownerDb.transaction().execute(async (tx) => {
      await sql`select set_config('app.role_code', '1', true)`.execute(tx);
      return sql<{ id: string }>`select id from platform_dues where society_id = ${a!.id}`.execute(
        tx,
      );
    });
    const res = await api('get', `/v1/platform/dues/${rows[0]!.id}/receipt`, admin);
    expect([res.status, res.body.code]).toEqual([409, 'INVALID_STATE']);
    expect((await rowsOf(a!.id)).get('files')).toEqual([]);
  });

  it('looks again and finds nothing to do', async () => {
    const [was, other] = [await rowsOf(a!.id), await rowsOf(b!.id)];
    t.email.clear();
    await passDays(1);
    await watch();
    await drain();
    expect(await rowsOf(a!.id)).toEqual(was);
    expect(await rowsOf(b!.id)).toEqual(other);
    expect(await readJobs(ownerDb, a!.id)).toHaveLength(1);
    expect(t.email.all()).toEqual([]);
  });
});
