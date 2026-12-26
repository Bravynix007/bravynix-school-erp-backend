import { setTimeout as sleep } from 'node:timers/promises';
import { Kysely, PostgresDialect, sql } from 'kysely';
import request from 'supertest';
import { newId } from '../../src/common/ids/ids.js';
import { DueProofRepository } from '../../src/modules/platform-billing/due-proof.repository.js';
import { DatabaseService, type Database } from '../../src/platform/database/index.js';
import { createPool } from '../../src/platform/database/database.service.js';
import { runMigrations } from '../../src/platform/database/migrator.js';
import { writeIdentitySeed } from '../../src/seeds/identity-seed.js';
import { personaByKey } from '../../src/seeds/two-worlds.js';
import { superAdminToken } from '../support/admin-token.js';
import { apiCaller } from '../support/api.js';
import { readAuditRows } from '../support/audit-rows.js';
import { clearBlocks, setBlock } from '../support/blocks.js';
import { FixtureModule } from '../support/fixture.module.js';
import { clearLoginState } from '../support/login-state.js';
import { PlatformFixtures, type SignedInPerson } from '../support/platform-fixtures.js';
import { SchoolKit, succeeded } from '../support/school-kit.js';
import { createTestApp, type TestApp } from '../support/test-app.js';

const migrationUrl = process.env.TEST_DATABASE_MIGRATION_URL!;
const superAdmin = personaByKey('SA1');
const PROOF = 15;
const STUDENT_DOCUMENT = 5;

const proofPath = (id: string) => `/v1/platform/dues/${id}/payment-proof`;
/** The tenant of the school's own `roleCode` at one Institution. */
const schoolTenant = (
  personId: string,
  societyId: string,
  institutionId: string,
  roleCode: 2 | 3,
) => ({
  personId,
  roleCode,
  societyId,
  institutionIds: [institutionId],
});
const answered = (res: { status: number; body: { code?: string } }) => [res.status, res.body.code];
/** What a proof upload asks for, with `fields` in place of its parts. */
const ticketBody = (institutionId: string, fields: object = {}) => ({
  purpose: PROOF,
  institutionId,
  contentType: 'application/pdf',
  sizeBytes: 20,
  fileName: 'proof.pdf',
  ...fields,
});

/**
 * The proof that a platform due was paid (PLT-29, PLT-65 to PLT-67, PLT-73, BIL-05; FIL-01 purpose 15): Super Admin
 * attaches a picture or PDF, looks at it, saves it and removes it, and the school it is about sees it only once Super
 * Admin shows it, then only the Society's Owners.
 */
describe('the proof of a platform payment', () => {
  let ownerDb: Kysely<unknown>;
  let t: TestApp;
  let fixtures: PlatformFixtures;
  let api: ReturnType<typeof apiCaller>;
  let kit: SchoolKit;
  let admin: string;
  let owner: SignedInPerson;
  let societyId: string;
  let first: string;
  let second: string;

  beforeAll(async () => {
    await runMigrations(migrationUrl, 'latest');
    ownerDb = new Kysely({
      dialect: new PostgresDialect({ pool: createPool(migrationUrl, 2, 30_000) }),
    });
    await writeIdentitySeed(ownerDb);
    t = await createTestApp({ imports: [FixtureModule] });
    fixtures = new PlatformFixtures(t, ownerDb);
    api = apiCaller(t);
    kit = new SchoolKit(t, api);
  });

  afterAll(async () => {
    await t.close();
    await ownerDb.destroy();
  });

  beforeEach(async () => {
    await clearLoginState(ownerDb);
    admin = await superAdminToken(t, ownerDb, superAdmin.id);
    const categoryId = (await kit.masters(admin, 'class-categories')).find(
      (c) => c.code === 'HIGH_SCHOOL',
    )!.id;
    societyId = await kit.society(admin);
    owner = await fixtures.owner(societyId);
    first = await kit.institution(owner.token, categoryId);
    second = await kit.institution(owner.token, categoryId);
    for (const institutionId of [first, second]) {
      succeeded(
        await api('post', `/v1/platform/institutions/${institutionId}/price-rates`, admin, {
          ratePerStudentAmount: '50.00',
          effectiveFromDate: '2026-04-01',
        }),
        201,
        'rate',
      );
    }
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await clearLoginState(ownerDb);
    await kit.cleanup(ownerDb);
    await fixtures.cleanup();
  });

  /** A Due due of 500.00 for the Institution. */
  const due = async (institutionId = first) => {
    const res = await request(t.app.getHttpServer())
      .post('/v1/platform/dues')
      .set('Authorization', `Bearer ${admin}`)
      .set('Idempotency-Key', newId())
      .send({
        institutionId,
        periodStartDate: '2026-04-01',
        periodEndDate: '2027-03-31',
        studentCount: 10,
        studentCountNote: 'From the register',
      });
    expect(res.status).toBe(201);
    return res.body.data.id as string;
  };

  const pay = (id: string, proofFileId?: unknown) =>
    api('post', `/v1/platform/dues/${id}/mark-paid`, admin, {
      version: 1,
      paidDate: '2026-05-10',
      paymentMode: 3,
      ...(proofFileId === undefined ? {} : { proofFileId }),
    });
  const paid = async (institutionId = first) => {
    const id = await due(institutionId);
    succeeded(await pay(id), 200, 'paid');
    return id;
  };

  const attach = (id: string, fileId: unknown, token = admin) =>
    api('put', proofPath(id), token, { fileId });
  const remove = (id: string, token = admin) => api('delete', proofPath(id), token);
  const links = (id: string, token = admin) => api('get', proofPath(id), token);
  const readDue = async (id: string) =>
    (await api('get', `/v1/platform/dues/${id}`, admin)).body.data as unknown as {
      dueStatus: number;
      version: number;
      paymentProof: Record<string, unknown> | null;
    };

  /** A Ready proof of the Institution, a PDF unless `jpeg`. */
  const proofFile = (institutionId = first, jpeg = false) =>
    kit.readyFile(admin, institutionId, { purpose: PROOF }, jpeg);

  /** What the sweep and the store know of a file, read past the policies. */
  const fileRow = (id: string) =>
    ownerDb.transaction().execute(async (tx) => {
      await sql`alter table files no force row level security`.execute(tx);
      const { rows } = await sql<{ delete_after: Date | null; object_key: string; bucket: number }>`
        select delete_after, object_key, storage_bucket as bucket from files where id = ${id}
      `.execute(tx);
      await sql`alter table files force row level security`.execute(tx);
      return rows[0]!;
    });

  const auditOf = (dueId: string) =>
    readAuditRows<{ action: string; entity_type: string; new_values: unknown }>(
      ownerDb,
      sql`entity_id = ${dueId} and entity_type = 'platform_due_proof'`,
    );

  const fetched = async (url: string) => {
    const address = new URL(url);
    return request(t.app.getHttpServer()).get(address.pathname).buffer(true);
  };

  it('is attached when a due is marked paid, then previewed and downloaded', async () => {
    const id = await due();
    const fileId = await proofFile();
    const res = await pay(id, fileId);
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({
      dueStatus: 2,
      paymentProof: {
        contentType: 'application/pdf',
        sizeBytes: 69,
        attachedAt: expect.any(String),
        attachedBy: { id: superAdmin.id },
      },
    });
    expect((await readDue(id)).paymentProof).toEqual(
      (res.body.data as unknown as { paymentProof: unknown }).paymentProof,
    );
    expect(await fileRow(fileId)).toMatchObject({
      bucket: 1,
      delete_after: null,
      object_key: expect.stringContaining(`${societyId}/${first}/15/`),
    });

    const given = await links(id);
    expect(given.status).toBe(200);
    const { previewUrl, downloadUrl, contentType } = given.body.data as unknown as {
      previewUrl: string;
      downloadUrl: string;
      contentType: string;
    };
    expect(contentType).toBe('application/pdf');
    const preview = await fetched(previewUrl);
    const download = await fetched(downloadUrl);
    for (const answer of [preview, download]) {
      expect(answer.status).toBe(200);
      expect(answer.headers['content-type']).toContain('application/pdf');
    }
    expect(preview.headers['content-disposition']).toMatch(
      /^inline; filename="payment-proof-BNX-[\w-]+\.pdf"$/,
    );
    // The console shows the preview in a frame of its own page.
    expect(preview.headers['x-frame-options']).toBeUndefined();
    expect(preview.headers['content-security-policy']).toBeUndefined();
    expect(download.headers['content-security-policy']).toBeDefined();
    expect(download.headers['content-disposition']).toMatch(
      /^attachment; filename="payment-proof-BNX-[\w-]+\.pdf"$/,
    );
    expect(download.headers['x-frame-options']).toBe('DENY');
    expect((await auditOf(id)).map((entry) => entry.action).toSorted()).toEqual([
      'platform_due_proof.add',
      'platform_due_proof.open',
    ]);
  });

  it('is added later to a Paid due, replaced and removed, and the files let go are swept', async () => {
    const id = await paid();
    expect((await readDue(id)).paymentProof).toBeNull();
    expect(answered(await links(id))).toEqual([404, 'NOT_FOUND']);
    expect(answered(await remove(id))).toEqual([404, 'NOT_FOUND']);

    const document = await proofFile();
    const picture = await proofFile(first, true);
    expect((await attach(id, document)).status).toBe(200);
    // The same file again changes nothing.
    expect((await attach(id, document)).status).toBe(200);
    expect(await auditOf(id)).toHaveLength(1);

    const replaced = await attach(id, picture);
    expect(replaced.body.data).toMatchObject({ paymentProof: { contentType: 'image/jpeg' } });
    expect((await fileRow(document)).delete_after).not.toBeNull();
    expect((await fileRow(picture)).delete_after).toBeNull();
    // A file that was let go is not taken up again.
    expect(answered(await attach(id, document))).toEqual([400, 'VALIDATION_FAILED']);

    const removed = await remove(id);
    expect(removed.status).toBe(200);
    expect(removed.body.data).toMatchObject({ dueStatus: 2, paymentProof: null, version: 2 });
    expect((await fileRow(picture)).delete_after).not.toBeNull();
    expect((await auditOf(id)).map((entry) => entry.action).toSorted()).toEqual([
      'platform_due_proof.add',
      'platform_due_proof.remove',
      'platform_due_proof.replace',
    ]);
  });

  it('is only for a Paid due, and a refused file leaves a due unpaid', async () => {
    const id = await due();
    const fileId = await proofFile();
    expect(answered(await attach(id, fileId))).toEqual([409, 'INVALID_STATE']);
    expect(
      (
        await api('post', `/v1/platform/dues/${id}/cancel`, admin, {
          version: 1,
          reason: 'Raised twice',
        })
      ).status,
    ).toBe(200);
    expect(answered(await attach(id, fileId))).toEqual([409, 'INVALID_STATE']);

    const open = await due();
    const elsewhere = await proofFile(second);
    const refused = await pay(open, elsewhere);
    expect(answered(refused)).toEqual([400, 'VALIDATION_FAILED']);
    expect(refused.body.errors).toEqual([
      expect.objectContaining({ field: 'proofFileId', code: 'INVALID_VALUE' }),
    ]);
    expect(await readDue(open)).toMatchObject({ dueStatus: 1, version: 1, paymentProof: null });
    expect(answered(await pay(open, newId()))).toEqual([404, 'NOT_FOUND']);
    expect((await readDue(open)).dueStatus).toBe(1);
  });

  it('takes only a Ready proof of the due’s Institution that proves no other due', async () => {
    const id = await paid();
    const other = await paid();
    const fileId = await proofFile();
    expect((await attach(id, fileId)).status).toBe(200);
    expect(answered(await attach(other, fileId))).toEqual([400, 'VALIDATION_FAILED']);
    expect(answered(await attach(other, await proofFile(second)))).toEqual([
      400,
      'VALIDATION_FAILED',
    ]);
    const unconfirmed = await api('post', '/v1/files/uploads', admin, ticketBody(first));
    expect(answered(await attach(other, unconfirmed.body.data.fileId))).toEqual([
      400,
      'VALIDATION_FAILED',
    ]);
    // Nor a file of the school's own, of another purpose.
    const theirs = await kit.readyFile(owner.token, first, { purpose: STUDENT_DOCUMENT });
    expect(answered(await attach(other, theirs))).toEqual([400, 'VALIDATION_FAILED']);
    expect((await readDue(other)).paymentProof).toBeNull();
  });

  it('answers two requests at once as if one had come after the other', async () => {
    const proofs = t.app.get(DueProofRepository, { strict: false });
    const find = proofs.find.bind(proofs);
    // Each request dwells after reading the due's proof, so that without the lock on the due the two would overlap.
    vi.spyOn(proofs, 'find').mockImplementation(async (tx, dueId) => {
      const found = await find(tx, dueId);
      await sleep(200);
      return found;
    });
    const id = await paid();
    const files = [await proofFile(), await proofFile()];
    const answers = await Promise.all(files.map((fileId) => attach(id, fileId)));
    expect(answers.map((res) => res.status)).toEqual([200, 200]);
    const letGo = await Promise.all(files.map(async (f) => (await fileRow(f)).delete_after));
    expect(letGo.filter((at) => at === null)).toHaveLength(1);
  });

  it('refuses a file that another due takes at the same moment, and leaves that due unpaid', async () => {
    const proofs = t.app.get(DueProofRepository, { strict: false });
    const fileId = await proofFile();
    const id = await paid();
    expect((await attach(id, fileId)).status).toBe(200);
    // As it is for a request that looked before the other had written.
    vi.spyOn(proofs, 'findByFile').mockResolvedValue(undefined);

    const open = await due();
    for (const [res, field] of [
      [await attach(await paid(), fileId), 'fileId'],
      [await pay(open, fileId), 'proofFileId'],
    ] as const) {
      expect(answered(res)).toEqual([400, 'VALIDATION_FAILED']);
      expect(res.body.errors).toEqual([expect.objectContaining({ field, code: 'INVALID_VALUE' })]);
    }
    expect(await readDue(open)).toMatchObject({ dueStatus: 1, version: 1, paymentProof: null });
  });

  it('is still taken for the due of a deactivated Institution', async () => {
    const id = await paid();
    expect((await api('delete', `/v1/institutions/${first}`, owner.token)).status).toBe(200);
    expect((await attach(id, await proofFile())).status).toBe(200);
    expect((await links(id)).status).toBe(200);
  });

  it('is uploaded only by Super Admin, as a picture or a PDF', async () => {
    expect(
      answered(await api('post', '/v1/files/uploads', owner.token, ticketBody(first))),
    ).toEqual([403, 'FORBIDDEN']);
    expect(
      answered(
        await api(
          'post',
          '/v1/files/uploads',
          admin,
          ticketBody(first, { contentType: 'text/csv' }),
        ),
      ),
    ).toEqual([415, 'FILE_TYPE_NOT_ALLOWED']);
    expect(
      answered(
        await api('post', '/v1/files/uploads', admin, ticketBody(first, { sizeBytes: 5_242_881 })),
      ),
    ).toEqual([413, 'FILE_TOO_LARGE']);
    expect(
      answered(
        await api(
          'post',
          '/v1/files/uploads',
          admin,
          ticketBody(first, { institutionId: newId() }),
        ),
      ),
    ).toEqual([404, 'NOT_FOUND']);
  });

  const show = (id: string, showToSchool: unknown, token = admin) =>
    api('patch', proofPath(id), token, { showToSchool });
  const ownerLinks = (id: string, token = owner.token) =>
    api('get', `/v1/platform-dues/${id}/payment-proof`, token);
  const offered = async (id: string) =>
    (
      (await api('get', `/v1/platform-dues/${id}`, owner.token)).body.data as unknown as {
        paymentProofAvailable: boolean;
      }
    ).paymentProofAvailable;

  it('is opened by the Society’s Owners once shown to the school, until hidden again', async () => {
    const id = await paid();
    const fileId = await proofFile();
    const attached = await attach(id, fileId);
    expect(attached.body.data).toMatchObject({ paymentProof: { showToSchool: false } });
    expect(await offered(id)).toBe(false);
    expect(answered(await ownerLinks(id))).toEqual([404, 'NOT_FOUND']);

    const shown = await show(id, true);
    expect(shown.status).toBe(200);
    expect(shown.body.data).toMatchObject({ version: 2, paymentProof: { showToSchool: true } });
    expect(await offered(id)).toBe(true);
    const given = await ownerLinks(id);
    expect(given.status).toBe(200);
    const { previewUrl, downloadUrl } = given.body.data as unknown as {
      previewUrl: string;
      downloadUrl: string;
    };
    for (const url of [previewUrl, downloadUrl]) expect((await fetched(url)).status).toBe(200);
    // Still not a file of the school's own, and nothing about it in the school's activity log.
    expect((await api('get', `/v1/files/${fileId}/download`, owner.token)).status).toBe(404);
    const log = await api('get', '/v1/audit-logs?limit=100', owner.token);
    expect(JSON.stringify(log.body.data)).not.toContain('platform_due_proof');

    const elsewhere = await fixtures.owner(await kit.society(admin));
    expect((await ownerLinks(id, elsewhere.token)).status).toBe(404);
    expect((await ownerLinks(id, admin)).status).toBe(403);

    expect((await show(id, false)).status).toBe(200);
    expect(await offered(id)).toBe(false);
    expect((await ownerLinks(id)).status).toBe(404);
    expect((await auditOf(id)).map((entry) => entry.action).toSorted()).toEqual([
      'platform_due_proof.add',
      'platform_due_proof.hide_from_school',
      'platform_due_proof.open',
      'platform_due_proof.show_to_school',
    ]);
  });

  it('can be shown as the due is marked paid or as it is attached, and a replacement starts hidden', async () => {
    const id = await due();
    const res = await api('post', `/v1/platform/dues/${id}/mark-paid`, admin, {
      version: 1,
      paidDate: '2026-05-10',
      paymentMode: 3,
      proofFileId: await proofFile(),
      showProofToSchool: true,
    });
    expect(res.body.data).toMatchObject({ paymentProof: { showToSchool: true } });
    expect((await ownerLinks(id)).status).toBe(200);

    const replaced = await attach(id, await proofFile());
    expect(replaced.body.data).toMatchObject({ paymentProof: { showToSchool: false } });
    expect((await ownerLinks(id)).status).toBe(404);

    const both = await api('put', proofPath(id), admin, {
      fileId: await proofFile(),
      showToSchool: true,
    });
    expect(both.body.data).toMatchObject({ paymentProof: { showToSchool: true } });
  });

  it('takes the tick only as a yes or a no, from Super Admin, for a proof that is there', async () => {
    const id = await paid();
    expect(answered(await show(id, true))).toEqual([404, 'NOT_FOUND']);
    const fileId = await proofFile();
    expect((await attach(id, fileId)).status).toBe(200);
    for (const value of [undefined, null, 'true', 1]) {
      expect(answered(await show(id, value))).toEqual([400, 'VALIDATION_FAILED']);
    }
    expect(
      answered(await api('put', proofPath(id), admin, { fileId, showToSchool: null })),
    ).toEqual([400, 'VALIDATION_FAILED']);
    expect(answered(await show(id, true, owner.token))).toEqual([403, 'FORBIDDEN']);

    const open = await due();
    const refused = await api('post', `/v1/platform/dues/${open}/mark-paid`, admin, {
      version: 1,
      paidDate: '2026-05-10',
      paymentMode: 3,
      showProofToSchool: true,
    });
    expect(refused.body.errors).toEqual([
      expect.objectContaining({ field: 'showProofToSchool', code: 'INVALID_VALUE' }),
    ]);
    expect((await readDue(open)).dueStatus).toBe(1);
  });

  it('lets the database give a shown proof to the Society’s Owner to read and nothing else', async () => {
    const id = await paid();
    const fileId = await proofFile();
    expect((await attach(id, fileId)).status).toBe(200);
    expect((await show(id, true)).status).toBe(200);
    const database = t.app.get(DatabaseService);
    const read = (roleCode: 2 | 3) =>
      database.transaction(schoolTenant(owner.person, societyId, first, roleCode), async (tx) => ({
        file: await tx.selectFrom('files').select('id').where('id', '=', fileId).execute(),
        proofs: await tx.selectFrom('platform_due_proofs').select('file_id').execute(),
      }));
    expect(await read(2)).toEqual({ file: [{ id: fileId }], proofs: [{ file_id: fileId }] });
    expect(await read(3)).toEqual({ file: [], proofs: [] });
    // The Owner of another Society, even one that names this school.
    const otherSociety = await kit.society(admin);
    const other = await fixtures.owner(otherSociety);
    expect(
      await database.transaction(
        schoolTenant(other.person, otherSociety, first, 2),
        async (tx) => ({
          file: await tx.selectFrom('files').select('id').where('id', '=', fileId).execute(),
          proofs: await tx.selectFrom('platform_due_proofs').select('file_id').execute(),
        }),
      ),
    ).toEqual({ file: [], proofs: [] });

    const changed = await database.transaction(
      schoolTenant(owner.person, societyId, first, 2),
      async (tx) => ({
        file: await tx
          .updateTable('files')
          .set({ delete_after: new Date() })
          .where('id', '=', fileId)
          .returning('id')
          .execute(),
        hidden: await tx
          .updateTable('platform_due_proofs')
          .set({ shown_to_school: false })
          .returning('id')
          .execute(),
        dropped: await tx.deleteFrom('platform_due_proofs').returning('id').execute(),
      }),
    );
    expect(changed).toEqual({ file: [], hidden: [], dropped: [] });
  });

  it('is still opened by the Owners while they are blocked', async () => {
    const id = await paid();
    expect((await attach(id, await proofFile())).status).toBe(200);
    expect((await show(id, true)).status).toBe(200);
    await setBlock(ownerDb, societyId, null, 1, true);
    expect(await offered(id)).toBe(true);
    expect((await ownerLinks(id)).status).toBe(200);
    await clearBlocks(ownerDb);
  });

  it('is still opened by the Owners once the Institution is deactivated', async () => {
    const id = await paid();
    expect((await attach(id, await proofFile())).status).toBe(200);
    expect((await show(id, true)).status).toBe(200);
    expect((await api('delete', `/v1/institutions/${first}`, owner.token)).status).toBe(200);
    expect(await offered(id)).toBe(true);
    expect((await ownerLinks(id)).status).toBe(200);
  });

  it('is never seen by the school while not shown: no endpoint, no file link, no audit entry, no row', async () => {
    const id = await paid();
    const fileId = await proofFile();
    expect((await attach(id, fileId)).status).toBe(200);
    expect((await links(id)).status).toBe(200);

    for (const res of [
      await attach(id, fileId, owner.token),
      await remove(id, owner.token),
      await links(id, owner.token),
    ]) {
      expect(answered(res)).toEqual([403, 'FORBIDDEN']);
    }
    expect(answered(await api('get', `/v1/files/${fileId}/download`, owner.token))).toEqual([
      404,
      'NOT_FOUND',
    ]);
    const billed = await api('get', `/v1/platform-dues/${id}`, owner.token);
    expect(billed.status).toBe(200);
    expect(billed.body.data).not.toHaveProperty('paymentProof');
    expect(billed.body.data).toMatchObject({ paymentProofAvailable: false });
    expect((await ownerLinks(id)).status).toBe(404);
    const log = await api('get', '/v1/audit-logs?limit=100', owner.token);
    expect(log.status).toBe(200);
    expect(JSON.stringify(log.body.data)).not.toContain('platform_due_proof');

    // The database itself hides the file from the Owner’s and an Admin’s context, and lets neither make one, turn
    // one of the school's own into one, or take a proof away.
    const database = t.app.get(DatabaseService);
    const theirs = await kit.readyFile(owner.token, first, { purpose: STUDENT_DOCUMENT });
    for (const roleCode of [2, 3] as const) {
      const tenant = { personId: owner.person, roleCode, societyId, institutionIds: [first] };
      const seen = await database.transaction(tenant, async (tx) => ({
        file: await tx.selectFrom('files').select('id').where('id', '=', fileId).execute(),
        proofs: await tx.selectFrom('platform_due_proofs').select('id').execute(),
        changed: await tx
          .updateTable('files')
          .set({ delete_after: new Date() })
          .where('id', '=', fileId)
          .returning('id')
          .execute(),
      }));
      expect(seen).toEqual({ file: [], proofs: [], changed: [] });
      const dropped = await database.transaction(tenant, (tx) =>
        tx.deleteFrom('platform_due_proofs').returning('id').execute(),
      );
      expect(dropped).toEqual([]);
      await expect(
        database.transaction(tenant, (tx) =>
          tx.updateTable('files').set({ purpose: PROOF }).where('id', '=', theirs).execute(),
        ),
      ).rejects.toThrow(/row-level security/);
      await expect(
        database.transaction(tenant, (tx) =>
          sql`
            insert into files (society_id, institution_id, storage_bucket, object_key, purpose, content_type, size_bytes)
            values (${societyId}, ${first}, 1, ${newId()}, 15, 'application/pdf', 1)
          `.execute(tx as unknown as Kysely<Database>),
        ),
      ).rejects.toThrow(/row-level security/);
    }
  });

  it('is kept by the database to a Paid due, and is never changed in place', async () => {
    const database = t.app.get(DatabaseService);
    const superTenant = {
      personId: superAdmin.id,
      roleCode: 1,
      societyId,
      institutionIds: [first],
    };
    const unpaid = await due();
    const spare = await proofFile();
    await expect(
      database.transaction(superTenant, (tx) =>
        tx
          .insertInto('platform_due_proofs')
          .values({
            created_by: superAdmin.id,
            society_id: societyId,
            institution_id: first,
            due_id: unpaid,
            file_id: spare,
          })
          .execute(),
      ),
    ).rejects.toThrow(/row-level security/);
    await expect(
      database.transaction(superTenant, (tx) =>
        sql`update platform_due_proofs set file_id = ${spare}`.execute(
          tx as unknown as Kysely<Database>,
        ),
      ),
    ).rejects.toThrow(/permission denied/);
  });

  it('is swept when it was never attached, and kept while it proves a due', async () => {
    const id = await paid();
    const kept = await proofFile();
    expect((await attach(id, kept)).status).toBe(200);
    const left = await proofFile();
    await sql`select maintenance.expire_files(30, 0)`.execute(ownerDb);
    expect((await fileRow(left)).delete_after).not.toBeNull();
    expect((await fileRow(kept)).delete_after).toBeNull();
  });
});
