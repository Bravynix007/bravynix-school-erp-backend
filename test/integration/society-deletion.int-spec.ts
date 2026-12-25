import { randomUUID } from 'node:crypto';
import { Kysely, PostgresDialect, sql } from 'kysely';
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

/** Thrown to end the transaction that read past row-level security. */
class Rollback extends Error {}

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

  /**
   * Every row of a Society in every tenant table, as text, read past row-level security by the owner of the tables
   * (the force is lifted for one transaction that is rolled back).
   */
  const rowsOf = async (societyId: string): Promise<Map<string, string[]>> => {
    const found = new Map<string, string[]>();
    const tables = await tenantTables();
    await expect(
      ownerDb.transaction().execute(async (tx) => {
        for (const { name } of tables) {
          await sql`alter table ${sql.table(name)} no force row level security`.execute(tx);
        }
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
        throw new Rollback();
      }),
    ).rejects.toBeInstanceOf(Rollback);
    return found;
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
           rate_per_student_amount, base_amount, total_amount, created_by)
        values (${societyId}, ${institution.id}, ${`DEL/${institution.key}`}, '2026-04-01', '2027-03-31', 0, 10,
          'Counted', ${seededRateId(institution.key)}, '50.00', '500.00', '500.00', ${superAdmin.id})`);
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
      await storage.store(keyOf(institution, societyId), Buffer.from('photo'), 'image/jpeg');
    }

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

  it('purges on the day, goes on after a stop, and can no longer be cancelled once started', async () => {
    const before = await rowsOf(a!.id);
    const empty = (await tenantTables())
      .map(({ name }) => name)
      .filter((name) => before.get(name)!.length === 0);
    // A table the two worlds leave empty would make the check below vacuous: seed it here or in its seed.
    expect(empty).toEqual([]);
    const other = await rowsOf(b!.id);

    await passDays(7);
    t.email.clear();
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
  });

  it('removes the files and the logins that were only the Society’s, and keeps the others', async () => {
    expect(await storage.read(keyOf(a1!, a!.id))).toBeNull();
    expect(await storage.read(keyOf(b1!, b!.id))).not.toBeNull();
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
