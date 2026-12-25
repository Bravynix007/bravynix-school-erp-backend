import { Kysely, PostgresDialect, sql } from 'kysely';
import request from 'supertest';
import { newId } from '../../src/common/ids/ids.js';
import { DatabaseService } from '../../src/platform/database/index.js';
import { createPool } from '../../src/platform/database/database.service.js';
import { runMigrations } from '../../src/platform/database/migrator.js';
import { writeIdentitySeed } from '../../src/seeds/identity-seed.js';
import { personaByKey } from '../../src/seeds/two-worlds.js';
import { apiCaller } from '../support/api.js';
import { superAdminToken } from '../support/admin-token.js';
import { readAuditRows } from '../support/audit-rows.js';
import { FixtureModule } from '../support/fixture.module.js';
import { clearLoginState } from '../support/login-state.js';
import { PlatformFixtures, type SignedInPerson } from '../support/platform-fixtures.js';
import { removeScratchSocieties } from '../support/scratch-society.js';
import { createTestApp, type TestApp } from '../support/test-app.js';

const migrationUrl = process.env.TEST_DATABASE_MIGRATION_URL!;
const superAdmin = personaByKey('SA1');
const missing = '00000000-0000-7000-8000-00000000ffff';

type Method = 'get' | 'post' | 'patch' | 'delete';

/** What the concurrency tests read of a response, from either way of sending a request. */
type Answer = Pick<request.Response, 'status' | 'body'>;

const ratesPath = (institutionId: string) =>
  `/v1/platform/institutions/${institutionId}/price-rates`;

const rate = (amount: string, effectiveFromDate: string, note?: string) => ({
  ratePerStudentAmount: amount,
  effectiveFromDate,
  ...(note === undefined ? {} : { note }),
});

describe('PLT-22, PLT-23, PLT-59 and PLT-60 per-student rates (PRD 9.2, API design 10.22)', () => {
  let ownerDb: Kysely<unknown>;
  let t: TestApp;
  let database: DatabaseService;
  let fixtures: PlatformFixtures;
  let admin: string;
  let api: ReturnType<typeof apiCaller>;
  const societies: string[] = [];
  const owners = new Map<string, SignedInPerson>();

  const asAdmin = (method: Method, path: string, body: object = {}) =>
    api(method, path, admin, body);

  const ownerOf = async (societyId: string) => {
    let owner = owners.get(societyId);
    if (!owner) {
      owner = await fixtures.owner(societyId);
      owners.set(societyId, owner);
    }
    return owner;
  };

  const society = async () => {
    const res = await asAdmin('post', '/v1/platform/societies', {
      name: 'Sunrise Trust',
      code: `S${newId().slice(-12)}`,
    });
    expect(res.status).toBe(201);
    societies.push(res.body.data.id);
    return res.body.data.id;
  };

  const institution = async (societyId: string) => {
    const owner = await ownerOf(societyId);
    const res = await api('post', '/v1/institutions', owner.token, {
      name: 'Green Valley School',
      code: `I${newId().slice(-10)}`,
      address: { line1: '12 Lake Road' },
    });
    expect(res.status).toBe(201);
    return res.body.data as { id: string };
  };

  const setRate = (institutionId: string, body: object) =>
    asAdmin('post', ratesPath(institutionId), body);

  const editRate = (institutionId: string, rateId: string, body: object) =>
    asAdmin('post', `${ratesPath(institutionId)}/${rateId}/replace`, body);

  const deleteRate = (institutionId: string, rateId: string) =>
    asAdmin('delete', `${ratesPath(institutionId)}/${rateId}`);

  /** An Institution with a rate in force since 2020 and one that starts in 2099. */
  const scheduledWorld = async () => {
    const societyId = await society();
    const inst = await institution(societyId);
    const started = await setRate(inst.id, rate('100.00', '2020-01-01'));
    const scheduled = await setRate(inst.id, rate('90.00', '2099-01-01', 'First offer'));
    return {
      societyId,
      institutionId: inst.id,
      startedId: started.body.data.id as string,
      rateId: scheduled.body.data.id as string,
    };
  };

  const listed = async (institutionId: string) =>
    (
      (await asAdmin('get', ratesPath(institutionId))).body.data as unknown as {
        id: string;
        ratePerStudentAmount: string;
        effectiveFromDate: string;
      }[]
    ).map((row) => [row.effectiveFromDate, row.ratePerStudentAmount]);

  /** A due for a period that starts in 2099, so it is worked out from the scheduled rate. */
  const raiseDue = (institutionId: string) =>
    request(t.app.getHttpServer())
      .post('/v1/platform/dues')
      .set('Authorization', `Bearer ${admin}`)
      .set('Idempotency-Key', newId())
      .send({
        institutionId,
        periodStartDate: '2099-01-01',
        periodEndDate: '2099-12-31',
        studentCount: 10,
        studentCountNote: 'Counted from the register',
      });

  /** How many requests are waiting for an advisory lock; polled until it reaches `count`. */
  const advisoryWaiters = async (count: number) => {
    await vi.waitFor(
      async () => {
        const { rows } = await sql<{ waiting: string }>`
          select count(*) as waiting from pg_locks where locktype = 'advisory' and not granted
        `.execute(ownerDb);
        expect(Number(rows[0]!.waiting)).toBe(count);
      },
      { timeout: 5000, interval: 20 },
    );
  };

  /** Holds the Institution's rates lock, lets the requests queue behind it in this order, then releases it. */
  const inTurn = async (
    institutionId: string,
    requests: readonly (() => PromiseLike<Answer>)[],
  ) => {
    const answers: Promise<Answer>[] = [];
    await ownerDb.transaction().execute(async (tx) => {
      await sql`
        select pg_advisory_xact_lock(hashtextextended(${`price_rates:${institutionId}`}, 0))
      `.execute(tx);
      for (const [index, send] of requests.entries()) {
        answers.push(Promise.resolve(send()));
        await advisoryWaiters(index + 1);
      }
    });
    return Promise.all(answers);
  };

  const audit = (entityId: string) =>
    readAuditRows<{
      action: string;
      actor_user_id: string;
      society_id: string;
      institution_id: string | null;
      new_values: Record<string, unknown> | null;
    }>(ownerDb, sql`entity_id = ${entityId}`);

  beforeAll(async () => {
    await runMigrations(migrationUrl, 'latest');
    ownerDb = new Kysely({
      dialect: new PostgresDialect({ pool: createPool(migrationUrl, 2, 30_000) }),
    });
    await writeIdentitySeed(ownerDb);
    t = await createTestApp({ imports: [FixtureModule] });
    database = t.app.get(DatabaseService);
    fixtures = new PlatformFixtures(t, ownerDb);
    api = apiCaller(t);
  });

  afterAll(async () => {
    await t.close();
    await ownerDb.destroy();
  });

  beforeEach(async () => {
    await clearLoginState(ownerDb);
    admin = await superAdminToken(t, ownerDb, superAdmin.id);
  });

  afterEach(async () => {
    await clearLoginState(ownerDb);
    await removeScratchSocieties(ownerDb, societies.splice(0));
    owners.clear();
    await fixtures.cleanup();
  });

  describe('who may call', () => {
    it('keeps pricing from Owners and Admins, who never see what BravyNix charges', async () => {
      const societyId = await society();
      const inst = await institution(societyId);
      const owner = await ownerOf(societyId);
      const adminOf = await fixtures.institutionAdmin(societyId, [inst.id]);
      await setRate(inst.id, rate('50.00', '2026-04-01'));

      const rateUrl = `${ratesPath(inst.id)}/${missing}`;
      for (const token of [owner.token, adminOf.token]) {
        for (const [method, path] of [
          ['get', ratesPath(inst.id)],
          ['post', ratesPath(inst.id)],
          ['post', `${rateUrl}/replace`],
          ['delete', rateUrl],
        ] as const) {
          const res = await api(method, path, token, rate('1.00', '2026-04-02'));
          expect([res.status, res.body.code]).toEqual([403, 'FORBIDDEN']);
        }
      }
      expect((await request(t.app.getHttpServer()).get(ratesPath(inst.id))).status).toBe(401);
    });

    it('lets only the Owners of the same Society read the rate rows at the database (BIL-03)', async () => {
      const societyId = await society();
      const other = await society();
      const inst = await institution(societyId);
      await setRate(inst.id, rate('50.00', '2026-04-01'));
      const seen = (tenant: object) =>
        database.transaction(tenant, (tx) =>
          sql<{
            institution_id: string;
          }>`select institution_id from institution_price_rates where institution_id = ${inst.id}`.execute(
            tx,
          ),
        );
      expect((await seen({ societyId, roleCode: 2 })).rows).toEqual([{ institution_id: inst.id }]);
      expect((await seen({ societyId: other, roleCode: 2 })).rows).toEqual([]);
      expect((await seen({ societyId, roleCode: 3, institutionIds: [inst.id] })).rows).toEqual([]);
    });
  });

  describe('PLT-23 set a rate', () => {
    it('answers 201 with the whole resource, and audits it with the Society and Institution', async () => {
      const societyId = await society();
      const inst = await institution(societyId);
      const res = await setRate(inst.id, rate('50.00', '2020-01-01', 'Agreed for the year'));
      expect(res.status).toBe(201);
      expect(res.body.data).toEqual({
        id: expect.any(String),
        institutionId: inst.id,
        ratePerStudentAmount: '50.00',
        effectiveFromDate: '2020-01-01',
        note: 'Agreed for the year',
        inForce: true,
        createdAt: expect.stringMatching(/Z$/),
        createdBy: { id: superAdmin.id, displayName: expect.any(String), roleName: 'Super Admin' },
      });
      const [entry, ...rest] = await audit(res.body.data.id);
      expect(rest).toEqual([]);
      expect(entry).toMatchObject({
        action: 'price_rate.set',
        actor_user_id: superAdmin.id,
        society_id: societyId,
        institution_id: inst.id,
        new_values: {
          rate_per_student_amount: '50.00',
          effective_from_date: '2020-01-01',
          note: 'Agreed for the year',
        },
      });
    });

    it('takes a free rate and a note of 500 characters, and leaves the note empty when none is given', async () => {
      const societyId = await society();
      const inst = await institution(societyId);
      const free = await setRate(inst.id, rate('0.00', '2020-01-01', 'n'.repeat(500)));
      expect(free.status).toBe(201);
      const plain = await setRate(inst.id, rate('99999999.99', '2020-02-01'));
      expect(plain.status).toBe(201);
      expect(plain.body.data).toMatchObject({ ratePerStudentAmount: '99999999.99', note: null });
    });

    it('answers 409 DUPLICATE on effectiveFromDate for a second rate that starts the same day', async () => {
      const societyId = await society();
      const inst = await institution(societyId);
      expect((await setRate(inst.id, rate('50.00', '2020-01-01'))).status).toBe(201);
      const again = await setRate(inst.id, rate('60.00', '2020-01-01'));
      expect([again.status, again.body.code]).toEqual([409, 'DUPLICATE']);
      expect(again.body.errors).toContainEqual(
        expect.objectContaining({ field: 'effectiveFromDate', code: 'DUPLICATE' }),
      );
      // The first rate is untouched, and another Institution may start the same day.
      const other = await institution(societyId);
      expect((await setRate(other.id, rate('60.00', '2020-01-01'))).status).toBe(201);
      const history = await asAdmin('get', ratesPath(inst.id));
      expect(history.body.data).toEqual([
        expect.objectContaining({ ratePerStudentAmount: '50.00' }),
      ]);
    });

    it('lets one of two parallel identical requests in and refuses the other', async () => {
      const societyId = await society();
      const inst = await institution(societyId);
      const answers = await Promise.all([
        setRate(inst.id, rate('50.00', '2020-01-01')),
        setRate(inst.id, rate('50.00', '2020-01-01')),
      ]);
      expect(answers.map((answer) => answer.status).toSorted()).toEqual([201, 409]);
    });

    it.each([
      ['no rate', { effectiveFromDate: '2020-01-01' }, 'ratePerStudentAmount', 'REQUIRED'],
      [
        'a number for the rate',
        { ratePerStudentAmount: 50, effectiveFromDate: '2020-01-01' },
        'ratePerStudentAmount',
        'INVALID_TYPE',
      ],
      [
        'a rate with one decimal',
        rate('50.5', '2020-01-01'),
        'ratePerStudentAmount',
        'INVALID_FORMAT',
      ],
      ['a negative rate', rate('-1.00', '2020-01-01'), 'ratePerStudentAmount', 'INVALID_FORMAT'],
      [
        'a rate past the column',
        rate('100000000.00', '2020-01-01'),
        'ratePerStudentAmount',
        'INVALID_FORMAT',
      ],
      ['no date', { ratePerStudentAmount: '50.00' }, 'effectiveFromDate', 'REQUIRED'],
      [
        'a date that does not exist',
        rate('50.00', '2026-02-30'),
        'effectiveFromDate',
        'INVALID_FORMAT',
      ],
      ['a blank note', rate('50.00', '2020-01-01', ''), 'note', 'TOO_SHORT'],
      [
        'a note of 501 characters',
        rate('50.00', '2020-01-01', 'n'.repeat(501)),
        'note',
        'TOO_LONG',
      ],
      [
        'a field it does not know',
        { ...rate('50.00', '2020-01-01'), institutionId: 'x' },
        'institutionId',
        'FIELD_NOT_ALLOWED',
      ],
    ])('answers 400 for %s', async (_what, body, field, code) => {
      const societyId = await society();
      const inst = await institution(societyId);
      const res = await setRate(inst.id, body);
      expect(res.status).toBe(400);
      expect(res.body.code).toBe('VALIDATION_FAILED');
      expect(res.body.errors).toContainEqual(expect.objectContaining({ field, code }));
    });

    it('answers 404 for an unknown Institution, and for an ID that is not a UUID', async () => {
      expect((await setRate(missing, rate('50.00', '2020-01-01'))).status).toBe(404);
      expect((await setRate('nope', rate('50.00', '2020-01-01'))).status).toBe(404);
    });

    it('answers 409 INVALID_STATE for a deactivated Institution or Society, and writes nothing', async () => {
      const societyId = await society();
      const inst = await institution(societyId);
      const owner = await ownerOf(societyId);
      await api('delete', `/v1/institutions/${inst.id}`, owner.token);
      const closed = await setRate(inst.id, rate('50.00', '2020-01-01'));
      expect([closed.status, closed.body.code]).toEqual([409, 'INVALID_STATE']);

      const otherSociety = await society();
      const open = await institution(otherSociety);
      await asAdmin('delete', `/v1/platform/societies/${otherSociety}`);
      const inactive = await setRate(open.id, rate('50.00', '2020-01-01'));
      expect([inactive.status, inactive.body.code]).toEqual([409, 'INVALID_STATE']);

      // The history stays readable, and empty.
      expect((await asAdmin('get', ratesPath(inst.id))).body.data).toEqual([]);
    });
  });

  describe('PLT-22 rate history', () => {
    it('is empty for an Institution with no rate yet', async () => {
      const societyId = await society();
      const inst = await institution(societyId);
      const res = await asAdmin('get', ratesPath(inst.id));
      expect([res.status, res.body.data, res.body.meta]).toEqual([200, [], null]);
    });

    it('lists the latest start first and marks the one rate in force today, never a future one', async () => {
      const societyId = await society();
      const inst = await institution(societyId);
      // Added out of order on purpose: the order comes from the dates.
      await setRate(inst.id, rate('55.00', '2021-06-01'));
      await setRate(inst.id, rate('50.00', '2020-01-01'));
      await setRate(inst.id, rate('70.00', '2999-01-01', 'Next century'));

      const res = await asAdmin('get', ratesPath(inst.id));
      expect(res.status).toBe(200);
      expect(
        (res.body.data as unknown as { effectiveFromDate: string; inForce: boolean }[]).map(
          (row) => [row.effectiveFromDate, row.inForce],
        ),
      ).toEqual([
        ['2999-01-01', false],
        ['2021-06-01', true],
        ['2020-01-01', false],
      ]);
    });

    it('marks nothing when every rate starts later', async () => {
      const societyId = await society();
      const inst = await institution(societyId);
      const created = await setRate(inst.id, rate('70.00', '2999-01-01'));
      expect(created.body.data).toMatchObject({ inForce: false });
      const res = await asAdmin('get', ratesPath(inst.id));
      expect((res.body.data as unknown as { inForce: boolean }[]).some((row) => row.inForce)).toBe(
        false,
      );
    });

    it('shows only the rates of that Institution, and answers 404 for an unknown one', async () => {
      const societyId = await society();
      const first = await institution(societyId);
      const second = await institution(societyId);
      await setRate(first.id, rate('50.00', '2020-01-01'));
      await setRate(second.id, rate('65.00', '2020-01-01'));
      const res = await asAdmin('get', ratesPath(first.id));
      expect(res.body.data).toEqual([expect.objectContaining({ ratePerStudentAmount: '50.00' })]);
      expect((await asAdmin('get', ratesPath(missing))).status).toBe(404);
    });
  });

  describe('PLT-59 edit a scheduled rate', () => {
    it('puts a new row in place of the old one, which is kept as removed, and audits the change', async () => {
      const { institutionId, rateId } = await scheduledWorld();

      const res = await editRate(institutionId, rateId, rate('80.00', '2099-04-01'));

      expect([res.status, res.body.data.ratePerStudentAmount, res.body.data.note]).toEqual([
        200,
        '80.00',
        null,
      ]);
      expect(res.body.data.id).not.toBe(rateId);
      expect(await listed(institutionId)).toEqual([
        ['2099-04-01', '80.00'],
        ['2020-01-01', '100.00'],
      ]);
      const kept = await database.transaction({ personId: superAdmin.id, roleCode: 1 }, (tx) =>
        sql<{ removed_by: string; rate: string }>`
          select removed_by, rate_per_student_amount as rate from institution_price_rates
          where id = ${rateId} and removed_at is not null
        `.execute(tx),
      );
      expect(kept.rows).toEqual([{ removed_by: superAdmin.id, rate: '90.00' }]);
      const [entry, ...rest] = await audit(res.body.data.id);
      expect([entry!.action, entry!.actor_user_id, rest]).toEqual([
        'price_rate.update',
        superAdmin.id,
        [],
      ]);
    });

    it('edits the amount alone, keeping the date the old row held', async () => {
      const { institutionId, rateId } = await scheduledWorld();
      const res = await editRate(institutionId, rateId, rate('0.00', '2099-01-01', 'Free'));
      expect(res.status).toBe(200);
      expect((await listed(institutionId))[0]).toEqual(['2099-01-01', '0.00']);
    });

    it('writes nothing when nothing changes', async () => {
      const { institutionId, rateId } = await scheduledWorld();
      const res = await editRate(institutionId, rateId, rate('90.00', '2099-01-01', 'First offer'));
      expect([res.status, res.body.data.id]).toEqual([200, rateId]);
    });

    it('refuses a date another rate holds, and leaves the rate as it was', async () => {
      const { institutionId, rateId } = await scheduledWorld();
      const res = await editRate(institutionId, rateId, rate('80.00', '2020-01-01'));
      expect([res.status, res.body.errors]).toEqual([
        409,
        [expect.objectContaining({ field: 'effectiveFromDate', code: 'DUPLICATE' })],
      ]);
      expect((await listed(institutionId))[0]).toEqual(['2099-01-01', '90.00']);
    });

    it('checks the body as a new rate is checked', async () => {
      const { institutionId, rateId } = await scheduledWorld();
      const res = await editRate(institutionId, rateId, rate('80', '2099-02-30'));
      expect(res.status).toBe(400);
    });

    it('answers 409 INVALID_STATE for a deactivated Society, and writes nothing', async () => {
      const { societyId, institutionId, rateId } = await scheduledWorld();
      await asAdmin('delete', `/v1/platform/societies/${societyId}`);
      const res = await editRate(institutionId, rateId, rate('80.00', '2099-01-01'));
      expect([res.status, res.body.code]).toEqual([409, 'INVALID_STATE']);
      expect((await listed(institutionId))[0]).toEqual(['2099-01-01', '90.00']);
    });
  });

  describe('PLT-60 delete a scheduled rate', () => {
    it('takes it out of the history, audits it, and frees its date for a new rate', async () => {
      const { institutionId, rateId } = await scheduledWorld();

      const res = await deleteRate(institutionId, rateId);

      expect([res.status, res.body.data]).toEqual([200, { id: rateId, status: 0 }]);
      expect(await listed(institutionId)).toEqual([['2020-01-01', '100.00']]);
      expect((await audit(rateId)).map((entry) => entry.action).toSorted()).toEqual([
        'price_rate.delete',
        'price_rate.set',
      ]);
      expect((await setRate(institutionId, rate('85.00', '2099-01-01'))).status).toBe(201);
    });

    it('answers 404 for a rate already deleted, one of another Institution, and one that never was', async () => {
      const { societyId, institutionId, rateId } = await scheduledWorld();
      const other = await institution(societyId);
      expect((await deleteRate(other.id, rateId)).status).toBe(404);
      expect((await deleteRate(institutionId, missing)).status).toBe(404);
      expect((await deleteRate(institutionId, rateId)).status).toBe(200);
      expect((await deleteRate(institutionId, rateId)).status).toBe(404);
      expect((await editRate(institutionId, rateId, rate('1.00', '2099-01-01'))).status).toBe(404);
    });

    it('refuses a rate that has started, 409 RATE_STARTED, to edit as to delete', async () => {
      const { institutionId, startedId } = await scheduledWorld();
      for (const res of [
        await deleteRate(institutionId, startedId),
        await editRate(institutionId, startedId, rate('1.00', '2099-06-01')),
      ]) {
        expect([res.status, res.body.code]).toEqual([409, 'RATE_STARTED']);
      }
      expect(await listed(institutionId)).toHaveLength(2);
    });

    it('takes the price an Owner is shown with it (BIL-03)', async () => {
      const { societyId, institutionId, rateId } = await scheduledWorld();
      await deleteRate(institutionId, rateId);
      const owner = await ownerOf(societyId);
      const res = await api('get', '/v1/platform-price-rates', owner.token);
      expect(res.status).toBe(200);
      expect(res.body.data).toEqual([
        expect.objectContaining({
          rateInForce: { ratePerStudentAmount: '100.00', effectiveFromDate: '2020-01-01' },
          upcomingRates: [],
        }),
      ]);
    });
  });

  describe('a rate a due uses', () => {
    it('cannot be edited or deleted until the due is cancelled, and the due keeps its rate', async () => {
      const { institutionId, rateId } = await scheduledWorld();
      const due = await raiseDue(institutionId);
      expect(due.body.data.priceRateId).toBe(rateId);

      for (const res of [
        await deleteRate(institutionId, rateId),
        await editRate(institutionId, rateId, rate('80.00', '2099-01-01')),
      ]) {
        expect([res.status, res.body.code]).toEqual([409, 'RATE_IN_USE']);
      }

      const cancelled = await asAdmin('post', `/v1/platform/dues/${due.body.data.id}/cancel`, {
        version: due.body.data.version,
        reason: 'Raised too early',
      });
      expect(cancelled.status).toBe(200);
      expect((await editRate(institutionId, rateId, rate('80.00', '2099-01-01'))).status).toBe(200);
      const after = await asAdmin('get', `/v1/platform/dues/${due.body.data.id}`);
      expect([after.body.data.priceRateId, after.body.data.ratePerStudentAmount]).toEqual([
        rateId,
        '90.00',
      ]);
    });

    it('stays locked once that due is paid', async () => {
      const { institutionId, rateId } = await scheduledWorld();
      const due = await raiseDue(institutionId);
      const paid = await asAdmin('post', `/v1/platform/dues/${due.body.data.id}/mark-paid`, {
        version: due.body.data.version,
        paidDate: '2026-04-01',
        paymentMode: 2,
      });
      expect(paid.status).toBe(200);

      const res = await deleteRate(institutionId, rateId);

      expect([res.status, res.body.code]).toEqual([409, 'RATE_IN_USE']);
    });

    it('is not deleted while a due is being raised from it', async () => {
      const { institutionId, rateId } = await scheduledWorld();
      const [due, deleted] = await inTurn(institutionId, [
        () => raiseDue(institutionId),
        () => deleteRate(institutionId, rateId),
      ]);
      expect([due!.status, due!.body.data.priceRateId]).toEqual([201, rateId]);
      expect([deleted!.status, deleted!.body.code]).toEqual([409, 'RATE_IN_USE']);
    });

    it('is not used by a due raised while it is being deleted', async () => {
      const { institutionId, rateId, startedId } = await scheduledWorld();
      const [deleted, due] = await inTurn(institutionId, [
        () => deleteRate(institutionId, rateId),
        () => raiseDue(institutionId),
      ]);
      expect(deleted!.status).toBe(200);
      expect([due!.status, due!.body.data.priceRateId]).toEqual([201, startedId]);
    });
  });

  describe('the table', () => {
    it('lets the app role remove a rate once, and never rewrite, restore or delete one', async () => {
      const societyId = await society();
      const inst = await institution(societyId);
      const created = await setRate(inst.id, rate('50.00', '2020-01-01'));
      const id = created.body.data.id;
      const tenant = { personId: superAdmin.id, roleCode: 1 as const };
      await expect(
        database.transaction(tenant, (tx) =>
          sql`update institution_price_rates set rate_per_student_amount = '1.00' where id = ${id}`.execute(
            tx,
          ),
        ),
      ).rejects.toThrow(/permission denied/);
      await expect(
        database.transaction(tenant, (tx) =>
          sql`delete from institution_price_rates where id = ${id}`.execute(tx),
        ),
      ).rejects.toThrow(/permission denied/);
      const remove = (values: ReturnType<typeof sql>) =>
        database.transaction(tenant, (tx) =>
          sql`update institution_price_rates set ${values} where id = ${id}`.execute(tx),
        );
      await expect(remove(sql`removed_at = null, removed_by = null`)).rejects.toThrow(
        /row-level security/,
      );
      const removal = sql`removed_at = now(), removed_by = ${superAdmin.id}`;
      expect((await remove(removal)).numAffectedRows).toBe(1n);
      // A removed row is out of the update policy's reach, so nothing changes it again.
      expect((await remove(sql`removed_at = null, removed_by = null`)).numAffectedRows).toBe(0n);
    });

    it('lets nobody but a Super Admin remove a rate, not even an Owner who reads it', async () => {
      const { societyId, institutionId, rateId } = await scheduledWorld();
      const owner = await ownerOf(societyId);
      const asOwner = { personId: owner.person, roleCode: 2 as const, societyId };
      const removed = await database.transaction(asOwner, (tx) =>
        sql`update institution_price_rates set removed_at = now(), removed_by = ${owner.person}
          where id = ${rateId}`.execute(tx),
      );
      expect(removed.numAffectedRows).toBe(0n);
      expect(await listed(institutionId)).toHaveLength(2);
    });

    it('refuses a negative rate and a blank note even when written directly', async () => {
      const societyId = await society();
      const inst = await institution(societyId);
      const tenant = { personId: superAdmin.id, roleCode: 1 as const, societyId };
      const insert = (amount: string, note: string | null) =>
        database.transaction(tenant, (tx) =>
          sql`insert into institution_price_rates
              (society_id, institution_id, rate_per_student_amount, effective_from_date, note, created_by)
            values (${societyId}, ${inst.id}, ${amount}, '2020-01-01', ${note}, ${superAdmin.id})`.execute(
            tx,
          ),
        );
      await expect(insert('-0.01', null)).rejects.toThrow(/ck_institution_price_rates_rate/);
      await expect(insert('1.00', '   ')).rejects.toThrow(/ck_institution_price_rates_note/);
    });

    it('lets nobody but a Super Admin insert a rate, whatever Society and Institution they name', async () => {
      const societyId = await society();
      const inst = await institution(societyId);
      const insertAs = (tenant: { roleCode: number; personId?: string }) =>
        database.transaction({ ...tenant, societyId, institutionIds: [inst.id] }, (tx) =>
          sql`insert into institution_price_rates
                (society_id, institution_id, rate_per_student_amount, effective_from_date, created_by)
              values (${societyId}, ${inst.id}, '1.00', '2020-01-01', ${superAdmin.id})`.execute(
            tx,
          ),
        );
      await expect(insertAs({ roleCode: 2 })).rejects.toThrow(/row-level security/);
      await expect(insertAs({ roleCode: 3 })).rejects.toThrow(/row-level security/);
      await expect(insertAs({ roleCode: 4 })).rejects.toThrow(/row-level security/);
      await expect(insertAs({ roleCode: 1, personId: superAdmin.id })).resolves.toBeDefined();
    });

    it('refuses a rate whose Society is not the Institution’s own', async () => {
      const societyId = await society();
      const other = await society();
      const inst = await institution(societyId);
      const tenant = { personId: superAdmin.id, roleCode: 1 as const };
      await expect(
        database.transaction(tenant, (tx) =>
          sql`insert into institution_price_rates
              (society_id, institution_id, rate_per_student_amount, effective_from_date, created_by)
            values (${other}, ${inst.id}, '1.00', '2020-01-01', ${superAdmin.id})`.execute(tx),
        ),
      ).rejects.toThrow(/fk_institution_price_rates_institution/);
    });
  });
});
