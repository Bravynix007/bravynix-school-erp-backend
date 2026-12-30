import { Kysely, PostgresDialect, sql, type Transaction } from 'kysely';
import { DatabaseService, type TenantContext } from '../../src/platform/database/index.js';
import { createPool } from '../../src/platform/database/database.service.js';
import type { Database } from '../../src/platform/database/schema.js';
import { runMigrations } from '../../src/platform/database/migrator.js';
import { writeAcademicSeed } from '../../src/seeds/academic-seed.js';
import { writeAiSeed } from '../../src/seeds/ai-seed.js';
import { writeBillingSeed } from '../../src/seeds/billing-seed.js';
import { writeFilesSeed } from '../../src/seeds/files-seed.js';
import { writeIdentitySeed } from '../../src/seeds/identity-seed.js';
import { seededStudentId, writeStaffSeed, writeStudentSeed } from '../../src/seeds/people-seed.js';
import { institutions, personaByKey, societies } from '../../src/seeds/two-worlds.js';
import { clearLoginState } from '../support/login-state.js';
import { createTestApp, type TestApp } from '../support/test-app.js';

const migrationUrl = process.env.TEST_DATABASE_MIGRATION_URL!;
const society = (key: string) => societies.find((s) => s.key === key)!;
const inst = (key: string) => institutions.find((i) => i.key === key)!;
const [socA, socB] = [society('A'), society('B')];
const [a1, a2, b1] = [inst('A1'), inst('A2'), inst('B1')];

/** Today in India, as the partitions and the usage rows name it. */
const today = sql`(now() at time zone 'Asia/Kolkata')::date`;

/**
 * The AI tables as the app role meets them (DDD 9.11; PRD 7.15, decisions 22, 23, 38 to 40): who reads and writes
 * which row, and how the daily and monthly partitions are made and dropped.
 */
describe('AI schema (DDD 9.11)', () => {
  let ownerDb: Kysely<unknown>;
  let t: TestApp;
  let database: DatabaseService;

  // A parent's request carries the person and the child, and no Society or Institution (ChildAccess).
  const parentA: TenantContext = {
    personId: personaByKey('P-A1-one').id,
    roleCode: 5,
    childIds: [seededStudentId('C-A1-one')],
  };
  const parentB: TenantContext = {
    personId: personaByKey('P-B1').id,
    roleCode: 5,
    childIds: [seededStudentId('C-B1-one')],
  };
  // What the server adds to that, once it has checked the child, for the usage and the settings of the child's school.
  const schoolOfA: TenantContext = { ...parentA, societyId: socA.id, institutionIds: [a1.id] };
  const schoolOfB: TenantContext = { ...parentB, societyId: socB.id, institutionIds: [b1.id] };
  const ownerA = {
    societyId: socA.id,
    institutionIds: [a1.id, a2.id],
    personId: personaByKey('SO-A1').id,
    roleCode: 2,
  };
  const adminA1 = {
    societyId: socA.id,
    institutionIds: [a1.id],
    personId: personaByKey('IA-A1').id,
    roleCode: 3,
  };
  const adminA2 = {
    societyId: socA.id,
    institutionIds: [a2.id],
    personId: personaByKey('IA-A1').id,
    roleCode: 3,
  };
  const teacherA = {
    societyId: socA.id,
    institutionIds: [a1.id],
    personId: personaByKey('T-A1-assigned').id,
    roleCode: 4,
  };
  const superAdmin: TenantContext = { personId: personaByKey('SA1').id, roleCode: 1 };

  /**
   * Runs a write as the tenant and rolls it back, so a test leaves nothing behind: the app role cannot delete, and the
   * table owner is held by the same row-level security.
   */
  const rolledBack = async <T>(
    tenant: TenantContext,
    work: (tx: Transaction<Database>) => Promise<T>,
  ) => {
    class Rollback extends Error {
      constructor(readonly result: T) {
        super('rollback');
      }
    }
    try {
      await database.transaction(tenant, async (tx) => {
        throw new Rollback(await work(tx));
      });
    } catch (error) {
      if (error instanceof Rollback) return error.result;
      throw error;
    }
    throw new Error('the work was not run');
  };

  const read = (tenant: TenantContext, table: string) =>
    database
      .transaction(tenant, (tx) =>
        sql<Record<string, unknown>>`select * from ${sql.table(table)}`.execute(tx),
      )
      .then((result) => result.rows);

  const writeMessage = (tenant: TenantContext, userId: string) =>
    rolledBack(tenant, (tx) =>
      sql`
        insert into ai_chat_messages (chat_date, society_id, institution_id, student_id, user_id, sender, content)
        values (${today}, ${socA.id}, ${a1.id}, ${seededStudentId('C-A1-one')}, ${userId}, 1, 'When is the next holiday?')
      `.execute(tx),
    );

  const insertAbout = (
    tenant: TenantContext,
    studentId: string,
    societyId: string,
    institutionId: string,
  ) =>
    rolledBack(tenant, (tx) =>
      sql`
        insert into ai_chat_messages (chat_date, society_id, institution_id, student_id, user_id, sender, content)
        values (${today}, ${societyId}, ${institutionId}, ${studentId}, ${tenant.personId!}, 1, 'hello')
      `.execute(tx),
    );

  const insertMessage = (sender: number, content: string) =>
    database.transaction(parentA, (tx) =>
      sql`
        insert into ai_chat_messages (chat_date, society_id, institution_id, student_id, user_id, sender, content)
        values (${today}, ${socA.id}, ${a1.id}, ${seededStudentId('C-A1-one')}, ${parentA.personId!}, ${sender}, ${content})
      `.execute(tx),
    );

  const report = (tenant: TenantContext, reporter: string) =>
    rolledBack(tenant, (tx) =>
      sql`
        insert into ai_reports (society_id, institution_id, student_id, reporter_user_id, reason)
        values (${socA.id}, ${a1.id}, ${seededStudentId('C-A1-one')}, ${reporter}, 2)
      `.execute(tx),
    );

  const move = (tenant: TenantContext, status: number, note: string | null) =>
    rolledBack(tenant, async (tx) => {
      const updated = await sql`
        update ai_reports set report_status = ${status}, resolution_note = ${note}
        where society_id = ${socA.id}
      `.execute(tx);
      return Number(updated.numAffectedRows);
    });

  const reportAgain = () =>
    database.transaction(parentB, (tx) =>
      sql`
        insert into ai_reports (society_id, institution_id, student_id, reporter_user_id, reported_message_id, reason, comment)
        select society_id, institution_id, student_id, reporter_user_id, reported_message_id, 3, 'again'
        from ai_reports
      `.execute(tx),
    );

  /** One call written the only way the usage can be written, then what the school's day and the log hold. */
  const record = (tenant: TenantContext, studentId: string, outcome: number) =>
    rolledBack(tenant, async (tx) => {
      await sql`
        select ai_record_call(${studentId}, ${today}, 'gemini-2.5-flash', 1::smallint, 100, 20, 0.001, ${outcome}::smallint, now())
      `.execute(tx);
      const day = await sql<{ question_count: number; input_tokens: string }>`
        select question_count, input_tokens::text from ai_usage_daily where institution_id = ${a1.id}
      `.execute(tx);
      // Super Admin reads the log, which no parent does.
      await sql`select set_config('app.role_code', '1', true)`.execute(tx);
      const log = await sql<{ call_outcome: number; user_id: string }>`
        select call_outcome, user_id from ai_usage_events where institution_id = ${a1.id}
        order by created_at desc, id limit 1
      `.execute(tx);
      return { day: day.rows[0]!, last: log.rows[0]! };
    });

  const set = (tenant: TenantContext) =>
    rolledBack(tenant, (tx) =>
      sql`
        insert into ai_institution_settings (institution_id, society_id, monthly_question_cap)
        values (${a2.id}, ${socA.id}, 100)
      `.execute(tx),
    );

  const cap = (value: number) =>
    rolledBack(superAdmin, (tx) =>
      sql`update ai_institution_settings set monthly_question_cap = ${value}`.execute(tx),
    );

  const exists = async (name: string) =>
    (
      await sql<{
        found: string | null;
      }>`select to_regclass(${`public.${name}`}) as found`.execute(ownerDb)
    ).rows[0]!.found !== null;

  const dayName = async (offset: number) =>
    (
      await sql<{ name: string }>`
        select 'ai_chat_messages_' || to_char((now() at time zone 'Asia/Kolkata')::date + ${offset}::integer, 'YYYY_MM_DD') as name
      `.execute(ownerDb)
    ).rows[0]!.name;

  beforeAll(async () => {
    await runMigrations(migrationUrl, 'latest');
    ownerDb = new Kysely({
      dialect: new PostgresDialect({ pool: createPool(migrationUrl, 2, 30_000) }),
    });
    await writeIdentitySeed(ownerDb);
    await writeBillingSeed(ownerDb);
    await writeAcademicSeed(ownerDb);
    await writeFilesSeed(ownerDb);
    await writeStaffSeed(ownerDb);
    await writeStudentSeed(ownerDb);
    await writeAiSeed(ownerDb);
    await clearLoginState(ownerDb);
    t = await createTestApp();
    database = t.app.get(DatabaseService);
  });

  afterAll(async () => {
    await t.close();
    await clearLoginState(ownerDb);
    await ownerDb.destroy();
  });

  describe("a person's chat", () => {
    it('is read by the person who asked, and by nobody else', async () => {
      expect(await read(parentA, 'ai_chat_messages')).toHaveLength(2);
      expect(await read(parentB, 'ai_chat_messages')).toHaveLength(2);
      // Another account with the same child, a parent of the other world, an Owner, an Admin and a teacher see none of it.
      expect(
        await read({ ...parentA, personId: personaByKey('P-cross').id }, 'ai_chat_messages'),
      ).toEqual([]);
      expect(await read({ ...parentB, childIds: parentA.childIds }, 'ai_chat_messages')).toEqual(
        [],
      );
      for (const other of [ownerA, adminA1, teacherA, superAdmin]) {
        expect(await read(other, 'ai_chat_messages')).toEqual([]);
      }
    });

    it('is written only as the person, about their own child', async () => {
      await expect(writeMessage(parentA, parentA.personId!)).resolves.toBeDefined();
      await expect(writeMessage(parentB, parentB.personId!)).rejects.toThrow(/row-level security/);
      await expect(writeMessage(parentA, personaByKey('P-cross').id)).rejects.toThrow(
        /row-level security/,
      );
      await expect(writeMessage(ownerA, parentA.personId!)).rejects.toThrow(/row-level security/);
    });

    it('is not written about another family’s child, nor under another Society than the child’s', async () => {
      const other = seededStudentId('C-B1-one');
      await expect(insertAbout(parentA, other, socB.id, b1.id)).rejects.toThrow(
        /row-level security/,
      );
      // The child's own Society only, whatever Institution of it the row names: the foreign key holds the pair.
      await expect(insertAbout(parentA, parentA.childIds![0]!, socB.id, a1.id)).rejects.toThrow(
        /row-level security/,
      );
    });

    it('is never changed or deleted by the app role', async () => {
      await expect(
        database.transaction(parentA, (tx) =>
          sql`update ai_chat_messages set content = 'x'`.execute(tx),
        ),
      ).rejects.toThrow(/permission denied/);
      await expect(
        database.transaction(parentA, (tx) => sql`delete from ai_chat_messages`.execute(tx)),
      ).rejects.toThrow(/permission denied/);
    });

    it('refuses an empty message and a sender that is neither the person nor the assistant', async () => {
      await expect(insertMessage(1, '  ')).rejects.toThrow(/ck_ai_chat_messages_content/);
      await expect(insertMessage(3, 'hello')).rejects.toThrow(/ck_ai_chat_messages_sender/);
      await expect(insertMessage(1, 'x'.repeat(4001))).rejects.toThrow(
        /ck_ai_chat_messages_content/,
      );
    });

    it('holds parts only on an answer, and only as a list', async () => {
      const withParts = (sender: number, parts: string) =>
        rolledBack(parentA, (tx) =>
          sql`
            insert into ai_chat_messages (chat_date, society_id, institution_id, student_id, user_id, sender, content, parts)
            values (${today}, ${socA.id}, ${a1.id}, ${seededStudentId('C-A1-one')}, ${parentA.personId!}, ${sender},
              'Try one?', ${parts}::jsonb)
          `.execute(tx),
        );
      await expect(withParts(2, '[{"type":"turn","text":"Try one?"}]')).resolves.toBeDefined();
      await expect(withParts(1, '[]')).rejects.toThrow(/ck_ai_chat_messages_parts/);
      await expect(withParts(2, '{"type":"turn"}')).rejects.toThrow(/ck_ai_chat_messages_parts/);
    });
  });

  describe('a report of an answer', () => {
    it('is read by the Owner of its Society, the Admin of its Institution and the Super Admin, and by nobody else', async () => {
      expect(await read(ownerA, 'ai_reports')).toHaveLength(1);
      expect(await read(adminA1, 'ai_reports')).toHaveLength(1);
      expect(await read(adminA2, 'ai_reports')).toEqual([]);
      expect(await read(teacherA, 'ai_reports')).toEqual([]);
      expect(await read(parentB, 'ai_reports')).toHaveLength(1);
      expect(
        await read({ ...parentB, personId: personaByKey('P-cross').id }, 'ai_reports'),
      ).toEqual([]);
      expect(await read(superAdmin, 'ai_reports')).toHaveLength(2);
    });

    it('shows its reporter their own report, and no other parent', async () => {
      expect(await read(parentA, 'ai_reports')).toHaveLength(1);
      expect(
        await read({ ...parentA, personId: personaByKey('P-cross').id }, 'ai_reports'),
      ).toEqual([]);
    });

    it('is written by the parent of the child as themselves, and by nobody else', async () => {
      await expect(report(parentA, parentA.personId!)).resolves.toBeDefined();
      await expect(report(parentA, personaByKey('P-cross').id)).rejects.toThrow(
        /row-level security/,
      );
      await expect(report(parentB, parentB.personId!)).rejects.toThrow(/row-level security/);
      await expect(report(adminA1, personaByKey('IA-A1').id)).rejects.toThrow(/row-level security/);
    });

    it('is not written about another family’s child, nor under another Society than the child’s', async () => {
      const file = (studentId: string, societyId: string, institutionId: string) =>
        rolledBack(parentA, (tx) =>
          sql`
            insert into ai_reports (society_id, institution_id, student_id, reporter_user_id, reason)
            values (${societyId}, ${institutionId}, ${studentId}, ${parentA.personId!}, 2)
          `.execute(tx),
        );
      await expect(file(seededStudentId('C-B1-one'), socB.id, b1.id)).rejects.toThrow(
        /row-level security/,
      );
      await expect(file(parentA.childIds![0]!, socB.id, a1.id)).rejects.toThrow(
        /row-level security/,
      );
    });

    it('has its status changed by Super Admin alone, and a Resolved one needs a note', async () => {
      // An Owner and an Admin may read it and cannot change it: the policy leaves them no row to update.
      expect(await move(ownerA, 2, null)).toBe(0);
      expect(await move(adminA1, 2, null)).toBe(0);
      expect(await move(parentA, 2, null)).toBe(0);
      expect(await move(superAdmin, 2, null)).toBe(1);
      await expect(move(superAdmin, 3, null)).rejects.toThrow(/ck_ai_reports_note/);
      await expect(move(superAdmin, 3, '   ')).rejects.toThrow(/ck_ai_reports_note/);
      expect(await move(superAdmin, 3, 'Checked with the school; the data was right.')).toBe(1);
    });

    it('refuses the same answer reported twice by the same person', async () => {
      await expect(reportAgain()).rejects.toThrow(/uq_ai_reports_message/);
    });

    it('needs a comment when the reason is Other', async () => {
      await expect(
        database.transaction(parentA, (tx) =>
          sql`
            insert into ai_reports (society_id, institution_id, student_id, reporter_user_id, reason)
            values (${socA.id}, ${a1.id}, ${seededStudentId('C-A1-one')}, ${parentA.personId!}, 3)
          `.execute(tx),
        ),
      ).rejects.toThrow(/ck_ai_reports_comment/);
    });
  });

  describe('usage', () => {
    it('is totalled for the child’s school by an answered question, with the call logged for the parent', async () => {
      const done = await record(schoolOfA, seededStudentId('C-A1-one'), 1);
      expect(done.day).toEqual({ question_count: 4, input_tokens: '1900' });
      expect(done.last).toEqual({ call_outcome: 1, user_id: parentA.personId });
    });

    it('adds the tokens of a failed or cancelled call and not the question', async () => {
      for (const outcome of [2, 3]) {
        const done = await record(schoolOfA, seededStudentId('C-A1-one'), outcome);
        expect(done.day).toEqual({ question_count: 3, input_tokens: '1900' });
        expect(done.last.call_outcome).toBe(outcome);
      }
    });

    it('is counted for a child over every guardian who asked, by answered questions only', async () => {
      const child = seededStudentId('C-A1-one');
      const counted = await rolledBack(schoolOfA, async (tx) => {
        const count = async () =>
          (await sql<{ n: number }>`select ai_questions_today(${child}, ${today}) as n`.execute(tx))
            .rows[0]!.n;
        const call = (outcome: number) =>
          sql`select ai_record_call(${child}, ${today}, 'gemini-2.5-flash', 1::smallint, 1, 1, 0, ${outcome}::smallint, now())`.execute(
            tx,
          );
        const before = await count();
        await call(1);
        await call(2);
        await sql`select set_config('app.person_id', ${personaByKey('P-cross').id}, true)`.execute(
          tx,
        );
        await call(1);
        await call(3);
        return [before, await count()];
      });
      expect(counted).toEqual([1, 3]);
    });

    it('is counted for a child of the caller only, by a parent only, and per India day', async () => {
      const child = seededStudentId('C-A1-one');
      const count = (tenant: TenantContext, studentId: string, day: unknown = today) =>
        rolledBack(
          tenant,
          async (tx) =>
            (
              await sql<{
                n: number;
              }>`select ai_questions_today(${studentId}, ${day}) as n`.execute(tx)
            ).rows[0]!.n,
        );
      expect(await count(parentA, child)).toBe(1);
      expect(await count(parentA, child, sql`${today} + 1`)).toBe(0);
      await expect(count(parentA, seededStudentId('C-B1-one'))).rejects.toThrow(
        /not about a child of the caller/,
      );
      for (const staff of [ownerA, adminA1, teacherA, superAdmin]) {
        await expect(count({ ...staff, childIds: [child] }, child)).rejects.toThrow(
          /not about a child of the caller/,
        );
      }
    });

    it('leaves out a call of the next India day, and counts it on that day', async () => {
      const child = seededStudentId('C-A1-one');
      await sql`select maintenance.ensure_ai_usage_event_partitions(date_trunc('month', ${today})::date, 1)`.execute(
        ownerDb,
      );
      const counts = await rolledBack(parentA, async (tx) => {
        // An answered call at 01:00 on the next India day.
        await sql`
          select ai_record_call(${child}, ${today} + 1, 'gemini-2.5-flash', 1::smallint, 1, 1, 0, 1::smallint,
            ((${today} + 1)::timestamp at time zone 'Asia/Kolkata') + interval '1 hour')
        `.execute(tx);
        const countOn = async (day: unknown) =>
          (
            await sql<{
              n: number;
            }>`select ai_questions_today(${child}, ${day}) as n`.execute(tx)
          ).rows[0]!.n;
        return [await countOn(today), await countOn(sql`${today} + 1`)];
      });
      expect(counts).toEqual([1, 1]);
    });

    it('is written for a child of the caller only, by a parent only', async () => {
      const own = parentA.childIds![0]!;
      const other = seededStudentId('C-B1-one');
      await expect(record(schoolOfA, other, 1)).rejects.toThrow(/not about a child of the caller/);
      await expect(record(schoolOfB, own, 1)).rejects.toThrow(/not about a child of the caller/);
      for (const staff of [ownerA, adminA1, teacherA, superAdmin]) {
        await expect(record({ ...staff, childIds: [own] }, own, 1)).rejects.toThrow(
          /not about a child of the caller/,
        );
      }
    });

    it('cannot be written, lowered or deleted directly by the app role, whoever asks', async () => {
      for (const tenant of [schoolOfA, parentA, ownerA, adminA1, superAdmin]) {
        await expect(
          rolledBack(tenant, (tx) =>
            sql`update ai_usage_daily set question_count = 0, estimated_cost_inr = 0`.execute(tx),
          ),
        ).rejects.toThrow(/permission denied/);
        await expect(
          rolledBack(tenant, (tx) => sql`delete from ai_usage_daily`.execute(tx)),
        ).rejects.toThrow(/permission denied/);
        await expect(
          rolledBack(tenant, (tx) =>
            sql`
              insert into ai_usage_daily (usage_date, institution_id, society_id, question_count)
              values (${today}, ${a2.id}, ${socA.id}, 1)
            `.execute(tx),
          ),
        ).rejects.toThrow(/permission denied/);
        await expect(
          rolledBack(tenant, (tx) =>
            sql`
              insert into ai_usage_events (society_id, institution_id, student_id, user_id, model, prompt_version, call_outcome)
              values (${socA.id}, ${a1.id}, ${seededStudentId('C-A1-one')}, ${tenant.personId!}, 'x', 1, 1)
            `.execute(tx),
          ),
        ).rejects.toThrow(/permission denied/);
      }
    });

    it('is read across every school by Super Admin, and by an Owner or Admin only inside their scope', async () => {
      expect(await read(superAdmin, 'ai_usage_daily')).toHaveLength(3);
      expect(
        (await read(ownerA, 'ai_usage_daily')).map((row) => row.institution_id).toSorted(),
      ).toEqual([a1.id, a2.id].toSorted());
      expect((await read(adminA1, 'ai_usage_daily')).map((row) => row.institution_id)).toEqual([
        a1.id,
      ]);
    });

    it('logs each call without text, and only Super Admin reads the log', async () => {
      expect(await read(superAdmin, 'ai_usage_events')).toHaveLength(2);
      for (const other of [ownerA, adminA1, schoolOfA, schoolOfB]) {
        expect(await read(other, 'ai_usage_events')).toEqual([]);
      }
      const { rows } = await sql<{ column_name: string }>`
        select column_name from information_schema.columns where table_name = 'ai_usage_events'
      `.execute(ownerDb);
      expect(rows.map((row) => row.column_name)).not.toEqual(expect.arrayContaining(['content']));
    });
  });

  describe('the cap and the switch of an Institution', () => {
    it('are written by Super Admin alone', async () => {
      await expect(set(ownerA)).rejects.toThrow(/row-level security/);
      await expect(set(adminA1)).rejects.toThrow(/row-level security/);
      await expect(set(schoolOfA)).rejects.toThrow(/row-level security/);
      await expect(set(superAdmin)).resolves.toBeDefined();
    });

    it("are read for the child's own Institution, and Super Admin reads all", async () => {
      const own = await read(schoolOfA, 'ai_institution_settings');
      expect(
        own.map((row) => [row.institution_id, row.ai_enabled, row.monthly_question_cap]),
      ).toEqual([[a1.id, true, 500]]);
      expect(await read(schoolOfB, 'ai_institution_settings')).toHaveLength(1);
      expect(await read(superAdmin, 'ai_institution_settings')).toHaveLength(2);
    });

    it('are read inside the caller’s own Institution only, not in another Institution of the same Society', async () => {
      expect(
        (await read(adminA1, 'ai_institution_settings')).map((row) => row.institution_id),
      ).toEqual([a1.id]);
      // The Admin of the other Institution of Society A sees none: the row is another Institution's.
      expect(await read(adminA2, 'ai_institution_settings')).toEqual([]);
      // The Owner of both sees the row of the Institution that has one.
      expect(
        (await read(ownerA, 'ai_institution_settings')).map((row) => row.institution_id),
      ).toEqual([a1.id]);
    });

    it('refuses a cap below 0 or above 1,000,000', async () => {
      await expect(cap(-1)).rejects.toThrow(/ck_ai_institution_settings_cap/);
      await expect(cap(1_000_001)).rejects.toThrow(/ck_ai_institution_settings_cap/);
    });
  });

  describe('the partitions', () => {
    it('makes today and the days ahead, once', async () => {
      const ahead = await dayName(3);
      await sql`drop table if exists ${sql.table(ahead)}`.execute(ownerDb);
      const made = await sql<{ made: number }>`
        select maintenance.ensure_ai_chat_partitions((now() at time zone 'Asia/Kolkata')::date, 3) as made
      `.execute(ownerDb);
      expect(made.rows[0]!.made).toBe(1);
      expect(await exists(ahead)).toBe(true);
      const second = await sql<{ made: number }>`
        select maintenance.ensure_ai_chat_partitions((now() at time zone 'Asia/Kolkata')::date, 3) as made
      `.execute(ownerDb);
      expect(second.rows[0]!.made).toBe(0);
    });

    it('refuses a row of a day that has no partition', async () => {
      await expect(
        database.transaction(parentA, (tx) =>
          sql`
            insert into ai_chat_messages (chat_date, society_id, institution_id, student_id, user_id, sender, content)
            values ((now() at time zone 'Asia/Kolkata')::date + 20, ${socA.id}, ${a1.id}, ${seededStudentId('C-A1-one')}, ${parentA.personId!}, 1, 'hi')
          `.execute(tx),
        ),
      ).rejects.toThrow(/no partition/);
    });

    it("drops yesterday's chat with its rows at midnight, and keeps today's", async () => {
      const yesterday = await dayName(-1);
      await sql`
        select maintenance.ensure_ai_chat_partitions((now() at time zone 'Asia/Kolkata')::date - 1, 0)
      `.execute(ownerDb);
      await database.transaction(parentA, (tx) =>
        sql`
          insert into ai_chat_messages
            (chat_date, society_id, institution_id, student_id, user_id, sender, content)
          values ((now() at time zone 'Asia/Kolkata')::date - 1, ${socA.id}, ${a1.id}, ${seededStudentId('C-A1-one')},
            ${parentA.personId!}, 1, 'an old question')
        `.execute(tx),
      );
      expect(await exists(yesterday)).toBe(true);
      const dropped = await sql<{ dropped: number }>`
        select maintenance.drop_ai_chat_partitions_before((now() at time zone 'Asia/Kolkata')::date) as dropped
      `.execute(ownerDb);
      expect(dropped.rows[0]!.dropped).toBe(1);
      expect(await exists(yesterday)).toBe(false);
      expect(await exists(await dayName(0))).toBe(true);
      expect(await read(parentA, 'ai_chat_messages')).not.toEqual([]);
    });

    it('never drops today’s chat or a later day, whoever asks and whatever cutoff is given', async () => {
      for (const tenant of [parentA, schoolOfA, ownerA, superAdmin]) {
        await expect(
          rolledBack(tenant, (tx) =>
            sql`select maintenance.drop_ai_chat_partitions_before(date '2999-01-01')`.execute(tx),
          ),
        ).rejects.toThrow(/must not be after today/);
        await expect(
          rolledBack(tenant, (tx) =>
            sql`select maintenance.drop_ai_chat_partitions_before(null)`.execute(tx),
          ),
        ).rejects.toThrow(/must not be after today/);
      }
      expect(await exists(await dayName(0))).toBe(true);
      expect(await read(parentA, 'ai_chat_messages')).not.toEqual([]);
    });

    it('gives the app role no right on a partition by name', async () => {
      const name = await dayName(0);
      await expect(
        database.transaction(parentA, (tx) => sql`select * from ${sql.table(name)}`.execute(tx)),
      ).rejects.toThrow(/permission denied/);
    });

    it('makes the monthly partitions of the usage log, and drops one past 13 months with its rows', async () => {
      const made = await sql<{ made: number }>`
        select maintenance.ensure_ai_usage_event_partitions(date '2025-01-01', 0) as made
      `.execute(ownerDb);
      expect(made.rows[0]!.made).toBe(1);
      expect(await exists('ai_usage_events_2025_01')).toBe(true);
      const dropped = await sql<{ dropped: number }>`
        select maintenance.drop_ai_usage_event_partitions(13) as dropped
      `.execute(ownerDb);
      expect(dropped.rows[0]!.dropped).toBe(1);
      expect(await exists('ai_usage_events_2025_01')).toBe(false);
      expect(await read(superAdmin, 'ai_usage_events')).not.toEqual([]);
    });

    it('keeps the month that holds the day 13 months back, and drops the month before it', async () => {
      const { rows } = await sql<{ keep: string; gone: string; first: string }>`
        select to_char(date_trunc('month', now() - make_interval(months => 13)), 'YYYY_MM') as keep,
          to_char(date_trunc('month', now() - make_interval(months => 14)), 'YYYY_MM') as gone,
          to_char(date_trunc('month', now() - make_interval(months => 14)), 'YYYY-MM-DD') as first
      `.execute(ownerDb);
      const { keep, gone, first } = rows[0]!;
      await sql`select maintenance.ensure_ai_usage_event_partitions(${first}::date, 1)`.execute(
        ownerDb,
      );
      expect(await exists(`ai_usage_events_${gone}`)).toBe(true);
      expect(await exists(`ai_usage_events_${keep}`)).toBe(true);
      await sql`select maintenance.drop_ai_usage_event_partitions(13)`.execute(ownerDb);
      expect(await exists(`ai_usage_events_${gone}`)).toBe(false);
      expect(await exists(`ai_usage_events_${keep}`)).toBe(true);
      // Longer keeps both.
      await sql`select maintenance.ensure_ai_usage_event_partitions(${first}::date, 0)`.execute(
        ownerDb,
      );
      await sql`select maintenance.drop_ai_usage_event_partitions(14)`.execute(ownerDb);
      expect(await exists(`ai_usage_events_${gone}`)).toBe(true);
      await sql`select maintenance.drop_ai_usage_event_partitions(13)`.execute(ownerDb);
    });

    it('refuses to keep the usage log for less than 13 months', async () => {
      await expect(
        sql`select maintenance.drop_ai_usage_event_partitions(12)`.execute(ownerDb),
      ).rejects.toThrow(/at least 13/);
    });
  });
});
