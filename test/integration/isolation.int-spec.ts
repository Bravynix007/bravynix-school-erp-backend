import { Kysely, PostgresDialect, sql } from 'kysely';
import request from 'supertest';
import { AuditService } from '../../src/platform/audit/index.js';
import { DatabaseService, type TenantContext } from '../../src/platform/database/index.js';
import { createPool } from '../../src/platform/database/database.service.js';
import { runMigrations } from '../../src/platform/database/migrator.js';
import { clearScope, scopeTo, writeAcademicSeed } from '../../src/seeds/academic-seed.js';
import { writeAiSeed } from '../../src/seeds/ai-seed.js';
import { writeAdsSeed } from '../../src/seeds/ads-seed.js';
import { writeAdmissionsSeed } from '../../src/seeds/admissions-seed.js';
import { writeAnnouncementsSeed } from '../../src/seeds/announcements-seed.js';
import { writeEventsSeed } from '../../src/seeds/events-seed.js';
import { writeAttendanceSeed } from '../../src/seeds/attendance-seed.js';
import { writeDiarySeed } from '../../src/seeds/diary-seed.js';
import { writeExamsSeed } from '../../src/seeds/exams-seed.js';
import { writeFeesSeed } from '../../src/seeds/fees-seed.js';
import { writeTimetableSeed } from '../../src/seeds/timetable-seed.js';
import { writeNotificationsSeed } from '../../src/seeds/notifications-seed.js';
import { writeFilesSeed } from '../../src/seeds/files-seed.js';
import {
  seededStaffId,
  seededStudentId,
  seededStudents,
  writeStaffSeed,
  writeStudentSeed,
} from '../../src/seeds/people-seed.js';
import { seededRateId, writeBillingSeed } from '../../src/seeds/billing-seed.js';
import { writeIdentitySeed } from '../../src/seeds/identity-seed.js';
import { institutions, personaByKey, societies } from '../../src/seeds/two-worlds.js';
import * as blocks from '../support/blocks.js';
import { FixtureModule } from '../support/fixture.module.js';
import { clearLoginState } from '../support/login-state.js';
import { signInAs } from '../support/sessions.js';
import { createTestApp, type TestApp } from '../support/test-app.js';

/**
 * The tenant-isolation suite (SDD 10.3 step 6, QA strategy 4): every tenant
 * table and every tenant-scoped endpoint so far, tried from each side of the
 * two worlds. A new tenant table or endpoint joins the checks below; a table
 * with no rows in both worlds fails here until its seed rows are written, so a
 * check can never pass by looking at an empty table.
 */
const migrationUrl = process.env.TEST_DATABASE_MIGRATION_URL!;

const world = (key: string) => societies.find((s) => s.key === key)!;
// A full Institution export run asked by Super Admin (PLT-38), as the migrator writes it.
const exportOf = (institution: (typeof institutions)[number]) => sql`
  insert into export_runs (society_id, institution_id, export_type, created_by)
  select society_id, id, 4, ${personaByKey('SA1').id} from institutions where id = ${institution.id}`;
const inst = (key: string) => institutions.find((i) => i.key === key)!;
const [socA, socB] = [world('A'), world('B')];
const [a1, a2, b1] = [inst('A1'), inst('A2'), inst('B1')];
const missing = '00000000-0000-7000-8000-00000000ffff';

/** Who signs in, as which role, and the Institutions their grant names. */
const callers = {
  ownerA: { persona: 'SO-A1', role: 2, society: socA, grants: [] as string[] },
  ownerB: { persona: 'SO-B1', role: 2, society: socB, grants: [] as string[] },
  adminA1: { persona: 'IA-A1', role: 3, society: socA, grants: [a1.id] },
  adminA12: { persona: 'IA-A12', role: 3, society: socA, grants: [a1.id, a2.id] },
  adminB1: { persona: 'IA-B1', role: 3, society: socB, grants: [b1.id] },
  // Teachers hold no grant: their role comes from the staff record the seed writes (DDD 7.2, M1).
  teacherA1: { persona: 'T-A1-assigned', role: 4, society: socA, grants: [] as string[] },
  teacherB1: { persona: 'T-B1', role: 4, society: socB, grants: [] as string[] },
} as const;
type CallerKey = keyof typeof callers;

let ownerDb: Kysely<unknown>;
let t: TestApp;
let database: DatabaseService;
const tokens = {} as Record<CallerKey, string>;

const get = (path: string, key: CallerKey) =>
  request(t.app.getHttpServer()).get(path).set('Authorization', `Bearer ${tokens[key]}`);
const rename = (institutionId: string, key: CallerKey, name: string) =>
  request(t.app.getHttpServer())
    .post(`/v1/fixtures/tenant/institutions/${institutionId}/rename`)
    .set('Authorization', `Bearer ${tokens[key]}`)
    .send({ name });

const setInstitution = (id: string, fields: 'inactive' | 'active') =>
  ownerDb.transaction().execute(async (tx) => {
    await sql`select set_config('app.role_code', '1', true)`.execute(tx);
    await sql`update institutions set status = ${fields === 'inactive' ? 0 : 1} where id = ${id}`.execute(
      tx,
    );
  });
const blockStaff = (institution: { id: string }) =>
  blocks.setBlock(ownerDb, socA.id, institution.id, 2, true);

const tenantTables = async () => {
  const { rows } = await sql<{ name: string; hasSociety: boolean; hasInstitution: boolean }>`
    select c.relname as name,
      exists (select 1 from pg_attribute a where a.attrelid = c.oid
        and a.attname = 'society_id' and not a.attisdropped) as "hasSociety",
      exists (select 1 from pg_attribute a where a.attrelid = c.oid
        and a.attname = 'institution_id' and not a.attisdropped) as "hasInstitution"
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind in ('r', 'p') and not c.relispartition
      and c.relname <> all (array['role_assignments', 'auth_sessions', 'access_blocks', 'institution_price_rates', 'platform_dues', 'platform_due_proofs', 'export_runs', 'number_sequences', 'ai_chat_messages', 'ai_usage_events', 'ai_question_reservations', 'ai_cap_notices'])
      and (c.relname = 'societies' or exists (
        select 1 from pg_attribute a where a.attrelid = c.oid
          and a.attname ~ '(^|_)(society|institution)_id$' and not a.attisdropped))
    order by c.relname
  `.execute(ownerDb);
  return rows;
};

const visible = async (table: string, tenant: TenantContext) => {
  const { rows } = await database.transaction(tenant, (tx) =>
    sql<Record<string, string | null>>`select * from ${sql.table(table)}`.execute(tx),
  );
  return rows;
};

/** One due for an Institution, written by the table owner with the Institution's seeded rate. */
const dueOf = (institution: (typeof institutions)[number], n: number) => sql`
  insert into platform_dues
    (society_id, institution_id, invoice_no, period_start_date, period_end_date,
     student_count_auto, student_count, student_count_note, price_rate_id,
     rate_per_student_amount, base_amount, total_amount, created_by)
  select society_id, id, ${`ISO/${n}`}, '2026-04-01', '2027-03-31', 0, 10, 'Counted',
    ${seededRateId(institution.key)}, '50.00', '500.00', '500.00', ${personaByKey('SA1').id}
  from institutions where id = ${institution.id}`;

const rates = (tenant: TenantContext) => visible('institution_price_rates', tenant);

const counters = (tenant: TenantContext) =>
  visible('number_sequences', tenant).then((rows) =>
    rows.map((row) => row.institution_id ?? 'platform').toSorted(),
  );

const seenBy = async (tenant: TenantContext) =>
  (await visible('access_blocks', tenant)).map((row) => row.society_id);

const strip = ({ body }: { body: Record<string, unknown> }) => ({
  ...body,
  requestId: undefined,
});

const studentsOf = (...keys: string[]) =>
  seededStudents
    .filter((s) => keys.includes(s.home.key))
    .map((s) => s.child.id)
    .toSorted();

describe('tenant isolation', () => {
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
    await writeNotificationsSeed(ownerDb);
    await writeEventsSeed(ownerDb);
    await writeTimetableSeed(ownerDb);
    await writeAttendanceSeed(ownerDb);
    await writeDiarySeed(ownerDb);
    await writeExamsSeed(ownerDb);
    await writeFeesSeed(ownerDb);
    await writeAdsSeed(ownerDb);
    await writeAdmissionsSeed(ownerDb);
    await writeAnnouncementsSeed(ownerDb);
    await writeAiSeed(ownerDb);
    await clearLoginState(ownerDb);
    // Role 3 grants need a staff record, which arrives with the People module.
    for (const caller of Object.values(callers)) {
      for (const institutionId of caller.grants) {
        await sql`
          insert into role_assignments (user_id, role_code, society_id, institution_id, staff_member_id)
          values (${personaByKey(caller.persona).id}, 3, ${caller.society.id}, ${institutionId}, gen_random_uuid())
        `.execute(ownerDb);
      }
    }
    t = await createTestApp({ imports: [FixtureModule] });
    database = t.app.get(DatabaseService);
    for (const [key, caller] of Object.entries(callers)) {
      tokens[key as CallerKey] = await signInAs(t, personaByKey(caller.persona).email, {
        roleCode: caller.role,
        societyId: caller.society.id,
      });
    }
    // One audit entry in each world, so the table checks see rows on both sides.
    const audit = t.app.get(AuditService);
    for (const [society, institution] of [
      [socA, a1],
      [socB, b1],
    ] as const) {
      await database.transaction(
        { societyId: society.id, institutionIds: [institution.id] },
        (tx) =>
          audit.record(tx, {
            action: 'isolation.probe',
            societyId: society.id,
            institutionId: institution.id,
          }),
      );
    }
  });

  afterAll(async () => {
    await t.close();
    await clearLoginState(ownerDb);
    for (const caller of Object.values(callers)) {
      if (caller.grants.length === 0) continue;
      await sql`delete from role_assignments where user_id = ${personaByKey(caller.persona).id} and role_code = 3`.execute(
        ownerDb,
      );
    }
    await ownerDb.destroy();
  });

  afterEach(async () => {
    for (const { id } of institutions) await setInstitution(id, 'active');
    await blocks.clearBlocks(ownerDb);
  });

  describe('every tenant table, read as the app role', () => {
    it('covers the tables built so far', async () => {
      expect((await tenantTables()).map((table) => table.name)).toEqual([
        'academic_years',
        'ad_banners',
        'admission_enquiries',
        'ai_institution_settings',
        'ai_reports',
        'ai_usage_daily',
        'announcements',
        'attendance_exceptions',
        'attendance_sessions',
        'audit_logs',
        'class_teacher_assignments',
        'classes',
        'diary_entries',
        'documents',
        'event_holiday_classes',
        'events',
        'exam_papers',
        'exams',
        'fee_receipt_settings',
        'fee_receipts',
        'fee_structure_categories',
        'fee_structure_instalments',
        'fee_structures',
        'files',
        'grade_bands',
        'import_runs',
        'inbox_items',
        'institution_class_categories',
        'institutions',
        'jobs',
        'marks_sheet_lines',
        'marks_sheets',
        'published_results',
        'result_publications',
        'sections',
        'societies',
        'staff_educations',
        'staff_emergency_contacts',
        'staff_identities',
        'staff_institutions',
        'staff_members',
        'staff_subjects',
        'student_achievements',
        'student_enrolments',
        'student_fee_account_lines',
        'student_fee_accounts',
        'student_fee_instalments',
        'student_guardians',
        'student_identities',
        'student_section_placements',
        'students',
        'subjects',
        'teaching_assignments',
        'time_slots',
        'timetable_entries',
      ]);
    });

    it.each([
      ['owner of A', 'SO-A1', socA, [a1.id, a2.id], 2],
      ['owner of B', 'SO-B1', socB, [b1.id], 2],
      ['admin of A1', 'IA-A1', socA, [a1.id], 3],
      ['admin of B1', 'IA-B1', socB, [b1.id], 3],
    ])(
      'shows the %s only their own world, and some of it',
      async (_who, personaKey, society, institutionIds, roleCode) => {
        for (const table of await tenantTables()) {
          // An inbox belongs to its receiver, not to a Society: it is read as the person it was written for.
          const personId = table.name === 'inbox_items' ? personaByKey(personaKey).id : undefined;
          const rows = await visible(table.name, {
            societyId: society.id,
            institutionIds,
            personId,
            roleCode,
          });
          // Only a member with a second Institution has extra Institutions, and Society B has one Institution.
          // The audit log is the Owner's alone (PRD 7.16): an Institution Admin reads none of it.
          const mayBeEmpty =
            (table.name === 'staff_institutions' && society.id === socB.id) ||
            (table.name === 'audit_logs' && roleCode !== 2);
          if (!mayBeEmpty) {
            expect(
              rows.length,
              `${table.name} has no rows in this world: write its seed rows so the check is not vacuous`,
            ).toBeGreaterThan(0);
          }
          if (table.name === 'audit_logs' && roleCode !== 2) expect(rows).toEqual([]);
          for (const row of rows) {
            // The attendance marks have no Society of their own (DDD 9.7): their Institution says whose they are.
            if (table.hasSociety || table.name === 'societies') {
              const owner = table.name === 'societies' ? row.id : row.society_id;
              expect({ table: table.name, society: owner }).toEqual({
                table: table.name,
                society: society.id,
              });
            }
            // Extra Institutions are read by Society, so an Admin of one Institution sees another's too.
            // A public picture (bucket 2: event and banner pictures) is read by its whole Society by design.
            const bySociety =
              table.name === 'staff_institutions' ||
              (table.name === 'files' && Number(row.storage_bucket) === 2);
            if (
              table.hasInstitution &&
              !bySociety &&
              institutionIds.length > 0 &&
              row.institution_id
            ) {
              expect(institutionIds).toContain(row.institution_id);
            }
          }
        }
      },
    );

    // Blocks are read by Owners only (an Institution Admin sees none by design),
    // so the generic check above, which wants rows for every role, leaves them out.
    it('shows an Owner the blocks of their own Society, and an admin or a request with no tenant none', async () => {
      await blocks.setBlock(ownerDb, socA.id, null, 1, true);
      await blocks.setBlock(ownerDb, socB.id, null, 1, true);
      expect(await seenBy({ societyId: socA.id, roleCode: 2 })).toEqual([socA.id]);
      expect(await seenBy({ societyId: socB.id, roleCode: 2 })).toEqual([socB.id]);
      expect(await seenBy({ societyId: socA.id, roleCode: 3, institutionIds: [a1.id] })).toEqual(
        [],
      );
      expect(await seenBy({ societyId: missing, roleCode: 2 })).toEqual([]);
      expect(await seenBy({})).toEqual([]);
    });

    // A counter is per Institution for receipts and enquiries, and platform-wide for invoices,
    // so the generic check above (a row for every role) leaves it out; it is tried here with
    // one receipt counter in each Institution of each world.
    it('shows each Institution’s counters only to its own Society, and the platform invoice counter to Super Admin alone', async () => {
      await ownerDb.transaction().execute(async (tx) => {
        await sql`select set_config('app.role_code', '1', true)`.execute(tx);
        await sql`delete from number_sequences`.execute(tx);
        for (const institution of [a1, a2, b1]) {
          await sql`insert into number_sequences (sequence_type, society_id, institution_id, period_key, prefix)
            values (1, ${institution.society === 'A' ? socA.id : socB.id}, ${institution.id}, '2026-2027', 'R/')`.execute(
            tx,
          );
        }
        await sql`insert into number_sequences (sequence_type, period_key, prefix) values (3, 'FY2026-27', 'BNX/')`.execute(
          tx,
        );
      });
      try {
        expect(await counters({ roleCode: 1 })).toEqual(
          [a1.id, a2.id, b1.id, 'platform'].toSorted(),
        );
        expect(
          await counters({ societyId: socA.id, roleCode: 2, institutionIds: [a1.id, a2.id] }),
        ).toEqual([a1.id, a2.id].toSorted());
        expect(
          await counters({ societyId: socA.id, roleCode: 3, institutionIds: [a1.id] }),
        ).toEqual([a1.id]);
        expect(
          await counters({ societyId: socB.id, roleCode: 2, institutionIds: [b1.id] }),
        ).toEqual([b1.id]);
        // Naming another world’s Institution does not reach it.
        expect(
          await counters({ societyId: socB.id, roleCode: 2, institutionIds: [a1.id] }),
        ).toEqual([]);
        expect(
          await counters({ societyId: missing, roleCode: 2, institutionIds: [a1.id] }),
        ).toEqual([]);
        expect(await counters({})).toEqual([]);
      } finally {
        await ownerDb.transaction().execute(async (tx) => {
          await sql`select set_config('app.role_code', '1', true)`.execute(tx);
          await sql`delete from number_sequences`.execute(tx);
        });
      }
    });

    // Rates are Super Admin's, and each Society's Owner reads their own Society's (BIL-03); an Institution Admin never sees pricing (PRD 3.2), and a request with no tenant reads none.
    it('shows Super Admin every rate, an Owner their own Society’s only, and an admin or a request with no tenant none', async () => {
      const everyone = (await rates({ roleCode: 1 })).map((row) => row.institution_id);
      expect(everyone.toSorted()).toEqual(institutions.map((i) => i.id).toSorted());
      const ownerOf = async (tenant: TenantContext) =>
        (await rates(tenant)).map((row) => row.institution_id).toSorted();
      expect(await ownerOf({ societyId: socA.id, roleCode: 2 })).toEqual(
        institutions
          .filter((i) => i.society === 'A')
          .map((i) => i.id)
          .toSorted(),
      );
      expect(await ownerOf({ societyId: socB.id, roleCode: 2 })).toEqual(
        institutions
          .filter((i) => i.society === 'B')
          .map((i) => i.id)
          .toSorted(),
      );
      expect(await rates({ societyId: socA.id, roleCode: 3, institutionIds: [a1.id] })).toEqual([]);
      expect(await rates({ societyId: missing, roleCode: 2 })).toEqual([]);
      expect(await rates({})).toEqual([]);
    });

    // Dues are Super Admin's, and each Society's Owner reads their own Society's (BIL-01): one due in each Institution of each world; an Admin and a request with no tenant read none.
    it('shows Super Admin every due, an Owner their own Society’s only, and an admin or a request with no tenant none', async () => {
      await ownerDb.transaction().execute(async (tx) => {
        await sql`select set_config('app.role_code', '1', true)`.execute(tx);
        await sql`delete from platform_dues where invoice_no like 'ISO/%'`.execute(tx);
        for (const [n, institution] of [a1, a2, b1].entries())
          await dueOf(institution, n).execute(tx);
      });
      try {
        const dues = (tenant: TenantContext) => visible('platform_dues', tenant);
        expect((await dues({ roleCode: 1 })).map((row) => row.institution_id).toSorted()).toEqual(
          [a1.id, a2.id, b1.id].toSorted(),
        );
        const ownerOf = async (tenant: TenantContext) =>
          (await dues(tenant)).map((row) => row.institution_id).toSorted();
        expect(await ownerOf({ societyId: socA.id, roleCode: 2 })).toEqual(
          [a1.id, a2.id].toSorted(),
        );
        expect(await ownerOf({ societyId: socB.id, roleCode: 2, institutionIds: [b1.id] })).toEqual(
          [b1.id],
        );
        expect(await dues({ societyId: socA.id, roleCode: 3, institutionIds: [a1.id] })).toEqual(
          [],
        );
        expect(await dues({ societyId: missing, roleCode: 2 })).toEqual([]);
        expect(await dues({})).toEqual([]);
      } finally {
        await ownerDb.transaction().execute(async (tx) => {
          await sql`alter table platform_dues no force row level security`.execute(tx);
          await sql`delete from platform_dues where invoice_no like 'ISO/%'`.execute(tx);
          await sql`alter table platform_dues force row level security`.execute(tx);
        });
      }
    });

    // Proofs of payment are BravyNix's own (migration 0092): one Paid due with a proof in each world, and only Super
    // Admin reads either row or its file.
    it('shows Super Admin every payment proof and its file, and an Owner, an admin or a request with no tenant none', async () => {
      const remove = () =>
        ownerDb.transaction().execute(async (tx) => {
          await sql`select set_config('app.role_code', '1', true)`.execute(tx);
          await sql`alter table platform_dues no force row level security`.execute(tx);
          await sql`delete from platform_due_proofs where due_id in
            (select id from platform_dues where invoice_no like 'ISO/%')`.execute(tx);
          await sql`delete from files where purpose = 15 and object_key like 'iso/%'`.execute(tx);
          await sql`delete from platform_dues where invoice_no like 'ISO/%'`.execute(tx);
          await sql`alter table platform_dues force row level security`.execute(tx);
        });
      await remove();
      await ownerDb.transaction().execute(async (tx) => {
        await sql`select set_config('app.role_code', '1', true)`.execute(tx);
        for (const [n, institution] of [a1, b1].entries()) {
          await dueOf(institution, n).execute(tx);
          await scopeTo(tx, institution.id, 'payment proof');
          await sql`
            update platform_dues set due_status = 2, paid_date = '2026-05-01', payment_mode = 1
             where invoice_no = ${`ISO/${n}`}
          `.execute(tx);
          // A statement of its own: the insert policy has to see the due already Paid.
          await sql`
            with proof as (
              insert into files (society_id, institution_id, storage_bucket, object_key, purpose, content_type, size_bytes)
              select society_id, institution_id, 1, ${`iso/${n}`}, 15, 'application/pdf', 1
                from platform_dues where invoice_no = ${`ISO/${n}`}
              returning id
            )
            insert into platform_due_proofs (society_id, institution_id, due_id, file_id, created_by)
            select d.society_id, d.institution_id, d.id, proof.id, ${personaByKey('SA1').id}
              from platform_dues d, proof where d.invoice_no = ${`ISO/${n}`}
          `.execute(tx);
        }
        await clearScope(tx);
      });
      try {
        const seen = async (tenant: TenantContext) => ({
          proofs: (await visible('platform_due_proofs', tenant)).map((row) => row.institution_id),
          files: (await visible('files', tenant))
            .filter((row) => String(row.purpose) === '15')
            .map((row) => row.institution_id),
        });
        const all = await seen({ roleCode: 1 });
        expect(all.proofs.toSorted()).toEqual([a1.id, b1.id].toSorted());
        expect(all.files.toSorted()).toEqual([a1.id, b1.id].toSorted());
        for (const tenant of [
          { societyId: socA.id, roleCode: 2, institutionIds: [a1.id, a2.id] },
          { societyId: socA.id, roleCode: 3, institutionIds: [a1.id] },
          {},
        ]) {
          expect(await seen(tenant)).toEqual({ proofs: [], files: [] });
        }
      } finally {
        await remove();
      }
    });

    // Full Institution exports are Super Admin's alone (PLT-38, migration 0085): not even the Owner of the Institution
    // reads a run, because a legal export holds the Aadhaar numbers.
    it('shows Super Admin every export run, and an Owner, an admin or a request with no tenant none', async () => {
      await ownerDb.transaction().execute(async (tx) => {
        await sql`select set_config('app.role_code', '1', true)`.execute(tx);
        for (const institution of [a1, b1]) await exportOf(institution).execute(tx);
      });
      try {
        const runs = (tenant: TenantContext) => visible('export_runs', tenant);
        expect((await runs({ roleCode: 1 })).map((row) => row.institution_id).toSorted()).toEqual(
          [a1.id, b1.id].toSorted(),
        );
        expect(
          await runs({ societyId: socA.id, roleCode: 2, institutionIds: [a1.id, a2.id] }),
        ).toEqual([]);
        expect(await runs({ societyId: socA.id, roleCode: 3, institutionIds: [a1.id] })).toEqual(
          [],
        );
        expect(await runs({})).toEqual([]);
      } finally {
        await ownerDb.transaction().execute(async (tx) => {
          await sql`select set_config('app.role_code', '1', true)`.execute(tx);
          await sql`delete from export_runs where institution_id in (${a1.id}, ${b1.id})`.execute(
            tx,
          );
        });
      }
    });

    it('shows a request that set no tenant nothing, from every table', async () => {
      for (const table of await tenantTables()) expect(await visible(table.name, {})).toEqual([]);
    });

    it('shows a tenant that is not a Society in the data nothing', async () => {
      for (const table of await tenantTables()) {
        expect(await visible(table.name, { societyId: missing })).toEqual([]);
      }
    });
  });

  describe('every tenant-scoped endpoint, called from each side', () => {
    it.each([
      ['ownerA', a1, 200],
      ['ownerA', a2, 200],
      ['ownerA', b1, 404],
      ['ownerB', a1, 404],
      ['ownerB', b1, 200],
      ['adminA1', a1, 200],
      ['adminA1', a2, 404],
      ['adminA1', b1, 404],
      ['adminA12', a1, 200],
      ['adminA12', a2, 200],
      ['adminA12', b1, 404],
      ['adminB1', a1, 404],
      ['adminB1', b1, 200],
      ['teacherA1', a1, 200],
      ['teacherA1', a2, 404],
      ['teacherA1', b1, 404],
      ['teacherB1', a1, 404],
      ['teacherB1', a2, 404],
      ['teacherB1', b1, 200],
    ] as const)('%s reading Institution %#: %s', async (key, institution, expected) => {
      const res = await get(`/v1/fixtures/tenant/institutions/${institution.id}`, key);
      expect(res.status).toBe(expected);
      if (expected === 200) expect(res.body.data).toMatchObject({ id: institution.id });
    });

    it.each([
      ['ownerA', socA, 200],
      ['ownerA', socB, 404],
      ['ownerB', socA, 404],
      ['adminA1', socA, 200],
      ['adminA1', socB, 404],
      ['adminB1', socA, 404],
      ['teacherA1', socA, 200],
      ['teacherA1', socB, 404],
      ['teacherB1', socA, 404],
      ['teacherB1', socB, 200],
    ] as const)('%s reading Society %#: %s', async (key, society, expected) => {
      expect((await get(`/v1/fixtures/tenant/societies/${society.id}`, key)).status).toBe(expected);
    });

    it.each([
      ['teacherA1', 'T-A1-assigned', 200],
      ['teacherA1', 'T-A1-other', 404],
      ['teacherA1', 'T-B1', 404],
      ['teacherB1', 'T-B1', 200],
      ['teacherB1', 'T-A1-assigned', 404],
      ['ownerA', 'T-A1-assigned', 200],
      ['ownerA', 'T-B1', 404],
      ['ownerB', 'T-B1', 200],
      ['ownerB', 'T-A1-assigned', 404],
      ['adminA1', 'T-A1-other', 200],
      ['adminA1', 'T-B1', 404],
      ['adminB1', 'T-A1-other', 404],
    ] as const)('%s reading the staff record of %s: %s', async (key, persona, expected) => {
      const res = await get(`/v1/staff/${seededStaffId(persona)}`, key);
      expect(res.status).toBe(expected);
      if (expected === 200) expect(res.body.data).toMatchObject({ id: seededStaffId(persona) });
    });

    it.each([
      ['ownerA', 'C-A1-one', 200],
      ['ownerA', 'C-cross-B1', 404],
      ['ownerB', 'C-B1-one', 200],
      ['ownerB', 'C-A1-one', 404],
      ['adminA1', 'C-A1-sib1', 200],
      ['adminA1', 'C-B1-one', 404],
      ['adminB1', 'C-A1-one', 404],
      ['adminB1', 'C-cross-B1', 200],
      ['teacherA1', 'C-A1-one', 403],
    ] as const)('%s reading the student record of %s: %s', async (key, child, expected) => {
      const res = await get(`/v1/students/${seededStudentId(child)}`, key);
      expect(res.status).toBe(expected);
      if (expected === 200) expect(res.body.data).toMatchObject({ id: seededStudentId(child) });
    });

    it('answers a foreign student exactly as it answers one that does not exist, and lists only the caller’s own', async () => {
      const absent = strip(await get(`/v1/students/${missing}`, 'adminA1'));
      const foreign = await get(`/v1/students/${seededStudentId('C-B1-one')}`, 'adminA1');
      expect(foreign.status).toBe(404);
      expect(strip(foreign)).toEqual(absent);
      const listed = async (key: CallerKey) =>
        ((await get('/v1/students?limit=100', key)).body.data as { id: string }[])
          .map((s) => s.id)
          .toSorted();
      expect(await listed('ownerA')).toEqual(studentsOf('A1', 'A2'));
      expect(await listed('adminA1')).toEqual(studentsOf('A1'));
      expect(await listed('adminB1')).toEqual(studentsOf('B1'));
      expect(await listed('ownerB')).toEqual(studentsOf('B1'));
    });

    it('answers a teacher asking for a record of the other world, or a colleague’s, exactly as for one that does not exist', async () => {
      const absent = strip(await get(`/v1/staff/${missing}`, 'teacherA1'));
      for (const persona of ['T-B1', 'T-A1-other']) {
        const res = await get(`/v1/staff/${seededStaffId(persona)}`, 'teacherA1');
        expect(res.status).toBe(404);
        expect(strip(res)).toEqual(absent);
      }
    });

    it('answers a foreign Institution exactly as it answers one that does not exist', async () => {
      const foreign = await get(`/v1/fixtures/tenant/institutions/${b1.id}`, 'ownerA');
      const absent = await get(`/v1/fixtures/tenant/institutions/${missing}`, 'ownerA');
      expect(foreign.status).toBe(404);
      expect(strip(foreign)).toEqual(strip(absent));
    });

    it("lets a write reach the caller's own Institution and no other, and leaves the other untouched", async () => {
      await rename(a1.id, 'ownerA', 'Renamed by A').expect(200);
      expect((await rename(b1.id, 'ownerA', 'Hijacked by A')).status).toBe(404);
      expect((await rename(a2.id, 'adminA1', 'Hijacked by A1 admin')).status).toBe(404);
      const names = await ownerDb
        .transaction()
        .execute(async (tx) => {
          await sql`select set_config('app.role_code', '1', true)`.execute(tx);
          return sql<{ id: string; name: string }>`select id, name from institutions`.execute(tx);
        })
        .then((result) => new Map(result.rows.map((row) => [row.id, row.name])));
      expect(names.get(a1.id)).toBe('Renamed by A');
      expect(names.get(a2.id)).toBe(a2.name);
      expect(names.get(b1.id)).toBe(b1.name);
      await rename(a1.id, 'ownerA', a1.name).expect(200);
    });

    it('answers 423 for an Institution whose staff are blocked and keeps the others open', async () => {
      await blockStaff(a2);
      expect((await get(`/v1/fixtures/tenant/institutions/${a2.id}`, 'adminA12')).status).toBe(423);
      expect((await get(`/v1/fixtures/tenant/institutions/${a1.id}`, 'adminA12')).status).toBe(200);
      // The staff block stops staff, not the Owner who runs the Institution.
      expect((await get(`/v1/fixtures/tenant/institutions/${a2.id}`, 'ownerA')).status).toBe(200);
    });

    it('stops an Institution Admin whose only Institution has its staff blocked on every Society call too', async () => {
      await blockStaff(a1);
      expect((await get(`/v1/fixtures/tenant/societies/${socA.id}`, 'adminA1')).status).toBe(423);
      expect((await get(`/v1/fixtures/tenant/institutions/${a1.id}`, 'adminA1')).status).toBe(423);
      // The Owner runs the whole Society and keeps working, and so does an admin with another Institution open.
      expect((await get(`/v1/fixtures/tenant/societies/${socA.id}`, 'ownerA')).status).toBe(200);
      expect((await get(`/v1/fixtures/tenant/societies/${socA.id}`, 'adminA12')).status).toBe(200);
      expect((await get(`/v1/fixtures/tenant/institutions/${a2.id}`, 'adminA12')).status).toBe(200);
      expect((await get(`/v1/fixtures/tenant/institutions/${a1.id}`, 'adminA12')).status).toBe(423);
      // Sign-in related calls stay open for the stopped admin.
      expect((await get('/v1/me', 'adminA1')).status).toBe(200);
    });

    it('stops an Owner on every call while the Owners are blocked, and nobody else', async () => {
      await blocks.setBlock(ownerDb, socA.id, null, 1, true);
      expect((await get(`/v1/fixtures/tenant/institutions/${a1.id}`, 'ownerA')).status).toBe(423);
      expect((await get(`/v1/fixtures/tenant/institutions/${a1.id}`, 'adminA1')).status).toBe(200);
      expect((await get(`/v1/fixtures/tenant/institutions/${b1.id}`, 'ownerB')).status).toBe(200);
    });

    it('answers 404 for a deactivated Institution', async () => {
      await setInstitution(a2.id, 'inactive');
      expect((await get(`/v1/fixtures/tenant/institutions/${a2.id}`, 'ownerA')).status).toBe(404);
      expect((await get(`/v1/fixtures/tenant/institutions/${a2.id}`, 'adminA12')).status).toBe(404);
    });

    it('stops an Institution Admin at once when the grant is revoked', async () => {
      await sql`update role_assignments set revoked_at = now() where user_id = ${personaByKey('IA-A1').id} and role_code = 3`.execute(
        ownerDb,
      );
      try {
        const res = await get(`/v1/fixtures/tenant/institutions/${a1.id}`, 'adminA1');
        expect(res.status).toBe(401);
        expect(res.body.code).toBe('SESSION_ENDED');
      } finally {
        await sql`update role_assignments set revoked_at = null, revoked_by = null, revoke_reason = null
          where user_id = ${personaByKey('IA-A1').id} and role_code = 3`.execute(ownerDb);
      }
    });
  });
});
