import { randomUUID } from 'node:crypto';
import { unzipSync } from 'fflate';
import { Kysely, PostgresDialect, sql } from 'kysely';
import request from 'supertest';
import { DatabaseService } from '../../src/platform/database/index.js';
import { createPool } from '../../src/platform/database/database.service.js';
import { runMigrations } from '../../src/platform/database/migrator.js';
import { ExportRegistry } from '../../src/platform/exports/index.js';
import { JobRunner } from '../../src/platform/jobs/index.js';
import { MAX_ATTEMPTS } from '../../src/platform/jobs/jobs.rules.js';
import { ExportReader } from '../../src/platform/exports/export-reader.js';
import { writeIdentitySeed } from '../../src/seeds/identity-seed.js';
import { personaByKey } from '../../src/seeds/two-worlds.js';
import { apiCaller } from '../support/api.js';
import { superAdminToken } from '../support/admin-token.js';
import { readAuditRows } from '../support/audit-rows.js';
import { FixtureModule } from '../support/fixture.module.js';
import { changeJobs, readJobs } from '../support/job-rows.js';
import { clearLoginState } from '../support/login-state.js';
import { PlatformFixtures, type SignedInPerson } from '../support/platform-fixtures.js';
import {
  SchoolKit,
  succeeded,
  type SchoolStudent,
  type StudentPlace,
} from '../support/school-kit.js';
import { createTestApp, type TestApp } from '../support/test-app.js';

const migrationUrl = process.env.TEST_DATABASE_MIGRATION_URL!;
const superAdmin = personaByKey('SA1');
// A synthetic number that passes the check digit; it belongs to no one.
const AADHAAR = '2345 6789 0124';
const LEGAL_REASON = 'Court order 41/2026 asks for the full student records';

interface RunBody {
  id: string;
  kind: string;
  runStatus: number;
  institutionId: string;
  includesSensitive: boolean;
  startedAt: string | null;
  finishedAt: string | null;
  result: { fileId: string; tables: { name: string; rows: number }[] } | null;
  error: { code: string; message: string } | null;
}

/** A CSV file of the ZIP as a header and rows of cells (the cells in these tests hold no comma or quote). */
function table(files: Record<string, Uint8Array>, name: string) {
  const text = Buffer.from(files[`${name}.csv`]!).toString('utf8');
  expect(text.startsWith('\uFEFF')).toBe(true);
  const [head, ...lines] = text.slice(1).trimEnd().split('\r\n');
  const header = head!.split(',');
  return {
    header,
    rows: lines.map((line) => {
      const cells = line.split(',');
      return Object.fromEntries(header.map((h, i) => [h, cells[i] ?? '']));
    }),
  };
}

/**
 * Super Admin's full Institution export (PLT-38, PLT-50 to PLT-52; API design 16; PRD decision 36; plan decision 2):
 * the run, the worker that writes the ZIP, what the ZIP holds and leaves out, who may reach it and how long it stays.
 */
describe('full Institution export', () => {
  let ownerDb: Kysely<unknown>;
  let t: TestApp;
  let fixtures: PlatformFixtures;
  let api: ReturnType<typeof apiCaller>;
  let kit: SchoolKit;
  let runner: JobRunner;
  let admin: string;
  let owner: SignedInPerson;
  let societyId: string;
  let first: string;
  let second: string;
  let firstPlace: StudentPlace;
  let diya: SchoolStudent;
  let ravi: SchoolStudent;

  const start = (
    institutionId: string,
    body: object = {},
    token = admin,
    key: string | null = randomUUID(),
  ) => {
    let req = request(t.app.getHttpServer())
      .post(`/v1/platform/institutions/${institutionId}/exports`)
      .set('Authorization', `Bearer ${token}`);
    if (key !== null) req = req.set('Idempotency-Key', key);
    return req.send(body);
  };
  const status = async (id: string) => {
    const res = await api('get', `/v1/platform/exports/${id}`, admin);
    expect(res.status).toBe(200);
    return res.body.data as unknown as RunBody;
  };
  const drain = async () => {
    while (await runner.runNext()) {
      // the worker drains the queue
    }
  };
  /** Starts an export of `institutionId`, lets the worker write it and answers the settled run. */
  const exported = async (institutionId: string, body: object = {}) => {
    const res = await start(institutionId, body);
    expect(res.status).toBe(202);
    await drain();
    return status(res.body.data.exportId as string);
  };
  /** The files of a Completed run's ZIP, fetched through the link PLT-52 gives. */
  const unzip = async (id: string) => {
    const link = await api('get', `/v1/platform/exports/${id}/download`, admin);
    expect(link.status).toBe(200);
    const url = new URL(link.body.data.url as unknown as string);
    const res = await request(t.app.getHttpServer())
      .get(`${url.pathname}${url.search}`)
      .buffer(true)
      .parse((r, done) => {
        const chunks: Buffer[] = [];
        r.on('data', (c: Buffer) => chunks.push(c));
        r.on('end', () => done(null, Buffer.concat(chunks)));
      });
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('application/zip');
    expect(res.headers['content-disposition']).toMatch(/institution-export-.+\.zip/);
    return unzipSync(res.body as Buffer);
  };
  /** Changes rows as Super Admin, whose row-level security binds the table owner too. */
  const asSuperAdmin = (change: ReturnType<typeof sql>) =>
    ownerDb.transaction().execute(async (tx) => {
      await sql`select set_config('app.role_code', '1', true)`.execute(tx);
      await change.execute(tx);
    });
  const audit = async (entityId: string) =>
    (
      await readAuditRows<{
        action: string;
        society_id: string | null;
        institution_id: string | null;
        actor_role_code: number | null;
        reason: string | null;
        new_values: unknown;
      }>(ownerDb, sql`entity_id = ${entityId}`)
    ).map((e) => ({
      action: e.action,
      societyId: e.society_id,
      institutionId: e.institution_id,
      role: e.actor_role_code,
      reason: e.reason,
      after: e.new_values,
    }));

  beforeAll(async () => {
    await runMigrations(migrationUrl, 'latest');
    ownerDb = new Kysely({
      dialect: new PostgresDialect({ pool: createPool(migrationUrl, 2, 30_000) }),
    });
    await writeIdentitySeed(ownerDb);
    t = await createTestApp({ imports: [FixtureModule] });
    runner = t.app.get(JobRunner);
    fixtures = new PlatformFixtures(t, ownerDb);
    api = apiCaller(t);
    kit = new SchoolKit(t, api);
  });

  afterAll(async () => {
    await t.close();
    await ownerDb.destroy();
  });

  beforeEach(async () => {
    vi.restoreAllMocks();
    await clearLoginState(ownerDb);
    admin = await superAdminToken(t, ownerDb, superAdmin.id);
    const categoryId = (await kit.masters(admin, 'class-categories')).find(
      (c) => c.code === 'HIGH_SCHOOL',
    )!.id;
    const classes = await kit.masters(admin, 'predefined-classes');
    const sections = await kit.masters(admin, 'predefined-sections');
    societyId = await kit.society(admin);
    owner = await fixtures.owner(societyId);
    first = await kit.institution(owner.token, categoryId);
    second = await kit.institution(owner.token, categoryId);
    const placeAt = async (institutionId: string): Promise<StudentPlace> => {
      const academicYearId = await kit.year(owner.token, institutionId);
      const classId = await kit.klass(
        owner.token,
        institutionId,
        classes.find((c) => c.code === 'C09')!.id,
      );
      const sectionId = await kit.section(
        owner.token,
        classId,
        sections.find((s) => s.code === 'A')!.id,
      );
      return { academicYearId, classId, sectionId };
    };
    firstPlace = await placeAt(first);
    diya = await kit.student(owner.token, first, firstPlace, { firstName: 'Diya' });
    ravi = await kit.student(owner.token, second, await placeAt(second), { firstName: 'Ravi' });
    succeeded(
      await api('put', `/v1/students/${diya.id}/identity`, owner.token, { aadhaarNumber: AADHAAR }),
      200,
      'identity',
    );
  });

  afterEach(async () => {
    await clearLoginState(ownerDb);
    await kit.cleanup(ownerDb);
    await fixtures.cleanup();
  });

  describe('what the export covers', () => {
    it('has a decision, written or left out, for every table that holds an Institution’s rows', async () => {
      const { rows } = await sql<{ table_name: string }>`
        select c.relname as table_name
          from pg_class c
          join pg_namespace n on n.oid = c.relnamespace
          join pg_attribute a on a.attrelid = c.oid and a.attname = 'institution_id' and not a.attisdropped
         where n.nspname = 'public' and c.relkind in ('r', 'p') and not c.relispartition
         order by 1
      `.execute(ownerDb);
      const decided = t.app.get(ExportRegistry).decided();
      const undecided = rows.map((r) => r.table_name).filter((name) => !decided.has(name));
      expect(undecided).toEqual([]);
    });

    it('names only tables that exist, each read without error', async () => {
      const reader = t.app.get(ExportReader);
      const database = t.app.get(DatabaseService);
      const files = await database.snapshot(
        { personId: superAdmin.id, roleCode: 2, societyId, institutionIds: [first] },
        60_000,
        (tx) => reader.read(tx, { societyId, institutionId: first }, true),
      );
      expect(files.map((f) => f.name)).toEqual(
        t.app
          .get(ExportRegistry)
          .tables()
          .map((r) => r.table),
      );
    });
  });

  describe('PLT-38 start and PLT-50 status', () => {
    it('answers 202 with the run to poll, a Location and Retry-After, and the worker completes it', async () => {
      const res = await start(first);
      expect(res.status).toBe(202);
      expect(res.body.data).toEqual({ exportId: expect.any(String), runStatus: 1 });
      const id = res.body.data.exportId as string;
      expect(res.headers.location).toBe(`/v1/platform/exports/${id}`);
      expect(res.headers['retry-after']).toBe('2');
      expect(await status(id)).toMatchObject({
        id,
        kind: 'export',
        runStatus: 1,
        institutionId: first,
        includesSensitive: false,
        startedAt: null,
        result: null,
        error: null,
      });
      await drain();
      const run = await status(id);
      expect(run).toMatchObject({ runStatus: 3, error: null });
      expect(run.startedAt).not.toBeNull();
      expect(run.finishedAt).not.toBeNull();
      expect(run.result!.tables).toContainEqual({ name: 'students', rows: 1 });
      expect(run.result!.tables).toContainEqual({ name: 'institutions', rows: 1 });
    });

    it('is audited as exports.start in the Institution, by Super Admin', async () => {
      const res = await start(first);
      expect(await audit(res.body.data.exportId as string)).toEqual([
        {
          action: 'exports.start',
          societyId,
          institutionId: first,
          role: 1,
          reason: null,
          after: { includesSensitive: false },
        },
      ]);
    });

    it('replays the same answer for a retry with the same key, and starts nothing more', async () => {
      const key = randomUUID();
      const one = await start(first, {}, admin, key);
      const two = await start(first, {}, admin, key);
      expect(two.status).toBe(202);
      expect(two.body.data).toEqual(one.body.data);
      expect(two.headers['idempotent-replayed']).toBe('true');
      expect(await readJobs(ownerDb, societyId, 'exports.institution')).toHaveLength(1);
    });

    it('needs an Idempotency-Key', async () => {
      const res = await start(first, {}, admin, null);
      expect(res.status).toBe(400);
      expect(res.body.code).toBe('IDEMPOTENCY_KEY_REQUIRED');
    });

    it('runs one export at a time for an Institution (409 EXPORT_ALREADY_RUNNING), and any number across them', async () => {
      expect((await start(first)).status).toBe(202);
      const again = await start(first);
      expect(again.status).toBe(409);
      expect(again.body.code).toBe('EXPORT_ALREADY_RUNNING');
      expect((await start(second)).status).toBe(202);
      await drain();
      expect((await start(first)).status).toBe(202);
    });

    it('says 404 for an Institution that does not exist, and for a run that does not exist', async () => {
      expect((await start(randomUUID())).status).toBe(404);
      expect((await api('get', `/v1/platform/exports/${randomUUID()}`, admin)).status).toBe(404);
    });

    it('exports a deactivated Institution, as a school that leaves is (DDD 14.4)', async () => {
      await asSuperAdmin(sql`update institutions set status = 0 where id = ${first}`);
      const run = await exported(first);
      expect(run.runStatus).toBe(3);
    });

    it('is Super Admin’s alone: an Owner of the Institution is refused every route', async () => {
      const started = await start(first);
      const id = started.body.data.exportId as string;
      await drain();
      expect((await start(first, {}, owner.token)).status).toBe(403);
      for (const path of [
        `/v1/platform/exports/${id}`,
        `/v1/platform/exports/${id}/download`,
        `/v1/platform/institutions/${first}/exports`,
      ]) {
        expect((await api('get', path, owner.token)).status).toBe(403);
      }
      // FIL-03 never hands out the ZIP, though its row is in the Owner's Society.
      const { fileId } = (await status(id)).result!;
      expect((await api('get', `/v1/files/${fileId}/download`, owner.token)).status).toBe(404);
    });

    it('fails the run when the worker gives up, leaving no file, so the Institution can be exported again', async () => {
      vi.spyOn(t.app.get(ExportReader), 'read').mockRejectedValue(new Error('connection lost'));
      const res = await start(first);
      const id = res.body.data.exportId as string;
      await changeJobs(ownerDb, societyId, sql`attempts = ${MAX_ATTEMPTS - 1}`);
      expect(await runner.runNext()).toBe(true);
      const run = await status(id);
      expect(run).toMatchObject({ runStatus: 4, result: null });
      expect(run.error).toEqual({ code: 'EXPORT_FAILED', message: expect.any(String) as string });
      const { rows } = await sql`
        select 1 from files where institution_id = ${first} and purpose = 13
      `.execute(ownerDb);
      expect(rows).toHaveLength(0);
      vi.restoreAllMocks();
      expect((await start(first)).status).toBe(202);
    });
  });

  describe('what the ZIP holds', () => {
    it('has a manifest and one CSV per table, with only this Institution’s rows', async () => {
      const run = await exported(first);
      const files = await unzip(run.id);
      expect(Object.keys(files).toSorted()).toEqual(
        ['manifest.json', ...run.result!.tables.map((x) => `${x.name}.csv`)].toSorted(),
      );
      const manifest = JSON.parse(Buffer.from(files['manifest.json']!).toString('utf8')) as Record<
        string,
        unknown
      >;
      expect(manifest).toMatchObject({
        exportId: run.id,
        institution: { id: first },
        societyId,
        includesSensitive: false,
      });
      const students = table(files, 'students');
      expect(students.rows.map((r) => r['first_name'])).toEqual(['Diya']);
      expect(students.header).not.toContain('search_text');
      expect(
        JSON.stringify(Object.values(files).map((f) => Buffer.from(f).toString('utf8'))),
      ).not.toContain(ravi.id);
      expect(table(files, 'institutions').rows.map((r) => r['id'])).toEqual([first]);
    });

    it('keeps the sealed Aadhaar out and shows the last four digits, as every screen does', async () => {
      const files = await unzip((await exported(first)).id);
      const identities = table(files, 'student_identities');
      expect(identities.header).toContain('aadhaar_last4');
      for (const hidden of [
        'aadhaar_ciphertext',
        'aadhaar_hmac',
        'aadhaar_key_version',
        'aadhaar_number',
      ]) {
        expect(identities.header).not.toContain(hidden);
      }
      expect(identities.rows).toEqual([
        expect.objectContaining({ student_id: diya.id, aadhaar_last4: '0124' }),
      ]);
      expect(table(files, 'ai_reports').header).not.toContain('chat_copy');
      expect(table(files, 'ai_reports').header).not.toContain('reported_answer');
    });

    it('lists the files by name without their keys, and the audit trail without addresses', async () => {
      const files = await unzip((await exported(first)).id);
      const list = table(files, 'files');
      expect(list.header).toEqual(expect.arrayContaining(['id', 'purpose', 'original_filename']));
      expect(list.header).not.toContain('object_key');
      expect(list.header).not.toContain('storage_bucket');
      expect(list.rows.map((r) => r['purpose'])).not.toContain('13');
      const trail = table(files, 'audit_logs');
      expect(trail.header).not.toContain('ip_address');
      expect(trail.header).not.toContain('user_agent');
      expect(trail.rows.length).toBeGreaterThan(0);
      expect(trail.rows.every((r) => r['institution_id'] === first)).toBe(true);
    });

    it('leaves out the billing notes only the Super Admin reads, even from a legal export', async () => {
      const marker = `platform-only-${randomUUID()}`;
      await t.app
        .get(DatabaseService)
        .transaction(
          { personId: superAdmin.id, roleCode: 2, societyId, institutionIds: [first] },
          (tx) =>
            sql`insert into audit_logs (id, created_at, society_id, institution_id, actor_user_id, actor_role_code,
                action, entity_type, entity_id, outcome, new_values)
              values (${randomUUID()}, now(), ${societyId}, ${first}, ${superAdmin.id}, 1, 'platform_due.cancel',
                'platform_due', ${randomUUID()}, 1,
                ${JSON.stringify({ cancel_reason: marker, student_count_note: marker, due_status: 3 })}::jsonb)`.execute(
              tx,
            ),
        );
      const files = await unzip(
        (
          await exported(first, {
            includesSensitive: true,
            reason: 'Court order asks for all records',
          })
        ).id,
      );
      expect(table(files, 'institution_price_rates').header).not.toContain('note');
      const dues = table(files, 'platform_dues').header;
      expect(dues).not.toContain('student_count_note');
      expect(dues).not.toContain('cancel_reason');
      const trail = Buffer.from(files['audit_logs.csv']!).toString('utf8');
      expect(trail).toContain('platform_due.cancel');
      expect(trail).toContain('due_status');
      expect(trail).not.toContain(marker);
    });

    it('writes the staff who work at the Institution, whose rows are the Society’s', async () => {
      const categoryId = (await kit.masters(admin, 'class-categories')).find(
        (c) => c.code === 'HIGH_SCHOOL',
      )!.id;
      const here = await kit.staff(owner.token, first, categoryId, { firstName: 'Meena' });
      const there = await kit.staff(owner.token, second, categoryId, { firstName: 'Kiran' });
      const files = await unzip((await exported(first)).id);
      const staff = table(files, 'staff_members').rows.map((r) => r['id']);
      expect(staff).toContain(here.id);
      expect(staff).not.toContain(there.id);
    });
  });

  describe('a legal export (SDD 13.4)', () => {
    it('needs a reason of 10 to 500 characters, and takes none without includesSensitive', async () => {
      const cases: [object, string][] = [
        [{ includesSensitive: true }, 'REQUIRED'],
        [{ includesSensitive: true, reason: 'too short' }, 'TOO_SHORT'],
        [{ includesSensitive: true, reason: 'x'.repeat(501) }, 'VALIDATION_FAILED'],
        [{ reason: LEGAL_REASON }, 'FIELD_NOT_ALLOWED'],
        [{ includesSensitive: 'yes' }, 'INVALID_TYPE'],
      ];
      for (const [body, code] of cases) {
        const res = await start(first, body);
        expect(res.status).toBe(400);
        if (code !== 'VALIDATION_FAILED') expect(JSON.stringify(res.body)).toContain(code);
      }
    });

    it('adds the full Aadhaar number and the reported chats, and audits the reason', async () => {
      const run = await exported(first, { includesSensitive: true, reason: `  ${LEGAL_REASON} ` });
      expect(run.includesSensitive).toBe(true);
      const files = await unzip(run.id);
      const identities = table(files, 'student_identities');
      expect(identities.header).not.toContain('aadhaar_ciphertext');
      expect(identities.rows).toEqual([
        expect.objectContaining({ student_id: diya.id, aadhaar_number: '234567890124' }),
      ]);
      expect(table(files, 'ai_reports').header).toEqual(
        expect.arrayContaining(['chat_copy', 'reported_answer']),
      );
      const [entry] = await audit(run.id);
      expect(entry).toMatchObject({
        action: 'exports.start',
        reason: LEGAL_REASON,
        after: { includesSensitive: true },
      });
      // That entry is BravyNix's own record: the trail in the file the school may be given says nothing of it.
      const trail = Buffer.from(files['audit_logs.csv']!).toString('utf8');
      expect(trail).not.toContain('export_run');
      expect(trail).not.toContain(LEGAL_REASON);
    });
  });

  describe('PLT-52 download and PLT-51 list', () => {
    it('says 409 EXPORT_NOT_READY until the run is Completed', async () => {
      const res = await start(first);
      const id = res.body.data.exportId as string;
      const early = await api('get', `/v1/platform/exports/${id}/download`, admin);
      expect(early.status).toBe(409);
      expect(early.body.code).toBe('EXPORT_NOT_READY');
    });

    it('gives a five-minute link and audits each one as exports.download', async () => {
      const run = await exported(first);
      const link = await api('get', `/v1/platform/exports/${run.id}/download`, admin);
      expect(link.body.data).toEqual({ url: expect.any(String), expiresAt: expect.any(String) });
      // The test clock is fixed, so the link lasts five minutes from the moment the run finished.
      const expiresIn =
        new Date(link.body.data.expiresAt as unknown as string).getTime() -
        new Date(run.finishedAt!).getTime();
      expect(expiresIn).toBeGreaterThan(240_000);
      expect(expiresIn).toBeLessThanOrEqual(300_000);
      expect((await audit(run.id)).map((e) => e.action)).toEqual([
        'exports.start',
        'exports.download',
      ]);
    });

    it('lists the Institution’s runs, newest first, and 404 for an Institution that does not exist', async () => {
      const older = await exported(first);
      const newer = await exported(first, { includesSensitive: true, reason: LEGAL_REASON });
      await exported(second);
      const res = await api('get', `/v1/platform/institutions/${first}/exports`, admin);
      expect(res.status).toBe(200);
      expect((res.body.data as unknown as RunBody[]).map((r) => r.id)).toEqual([
        newer.id,
        older.id,
      ]);
      expect(res.body.meta).toMatchObject({ totalItems: 2 });
      expect(
        (await api('get', `/v1/platform/institutions/${randomUUID()}/exports`, admin)).status,
      ).toBe(404);
    });
  });

  describe('keeping (DDD 9.12)', () => {
    it('keeps the ZIP 7 days, and the sweep removes a run 7 days after it finished', async () => {
      const run = await exported(first);
      const { rows } = await sql<{ due: boolean }>`
        select delete_after = confirmed_at + interval '7 days' as due from files where id = ${run.result!.fileId}
      `.execute(ownerDb);
      expect(rows).toEqual([{ due: true }]);
      const remove = async () =>
        (
          await sql<{
            removed: number;
          }>`select maintenance.remove_export_runs(7) as removed`.execute(ownerDb)
        ).rows[0]!.removed;
      await asSuperAdmin(
        sql`update export_runs set finished_at = now() - interval '6 days 23 hours' where id = ${run.id}`,
      );
      expect(await remove()).toBe(0);
      await asSuperAdmin(
        sql`update export_runs set finished_at = now() - interval '7 days 1 minute' where id = ${run.id}`,
      );
      expect(await remove()).toBe(1);
      expect((await api('get', `/v1/platform/exports/${run.id}`, admin)).status).toBe(404);
    });
  });
});
