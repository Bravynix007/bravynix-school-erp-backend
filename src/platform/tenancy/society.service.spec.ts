import { HttpStatus } from '@nestjs/common';
import type { Principal } from '../../common/auth/access-token-verifier.js';
import { AppException } from '../../common/http/app-exception.js';
import { FixedClock } from '../../common/time/clock.js';
import type { AuditService } from '../audit/index.js';
import { duplicateOn, type DatabaseService, type Tx } from '../database/index.js';
import type { GrantDirectory, GrantedPerson, PersonDirectory } from '../identity/index.js';
import type { InstitutionRepository } from './institution.repository.js';
import type { LogoFiles } from './logo-files.js';
import type { SocietyDues } from './society-dues.js';
import type { ListSocietiesQueryDto, UpdateSocietyDto } from './society.dto.js';
import type { SocietyOwnerService } from './society-owner.service.js';
import type { SocietyRepository, SocietyRow } from './society.repository.js';
import { SOCIETY_DEACTIVATED, SocietyService } from './society.service.js';

const principal: Principal = {
  personId: 'admin-1',
  sessionId: 'session-1',
  roleCode: 1,
  societyId: null,
  clientType: 'console',
  viaSupportAccess: false,
  displayName: null,
};

const society = (overrides: Partial<SocietyRow> = {}): SocietyRow => ({
  id: 'society-1',
  created_at: new Date('2026-10-01T00:00:00.000Z'),
  created_by: 'admin-1',
  updated_at: new Date('2026-10-01T00:00:00.000Z'),
  updated_by: 'admin-1',
  version: 2,
  status: 1,
  name: 'Sunrise',
  code: 'SUN',
  description: 'Old',
  email: null,
  country_code: null,
  phone_number: null,
  website: null,
  founded_date: null,
  address_line_1: null,
  address_line_2: null,
  pincode: null,
  logo_file_id: null,
  deletion_status: 0,
  deletion_due_at: null,
  deletion_scheduled_at: null,
  deletion_scheduled_by: null,
  deletion_reminded_at: null,
  purge_started_at: null,
  purge_steps_done: 0,
  purge_counts: {},
  deletion_notice_emails: null,
  deleted_at: null,
  owners_blocked: false,
  institution_count: 0,
  ...overrides,
});

const institution = (id: string, status: number) => ({
  id,
  code: id,
  name: id,
  status,
  staff_blocked: false,
  students_blocked: false,
});

function build(current: SocietyRow | null = society()) {
  const tx = {} as Tx;
  const transaction = vi.fn<DatabaseService['transaction']>((_tenant, work) => work(tx));
  const find = vi.fn<SocietyRepository['find']>().mockResolvedValue(current ?? undefined);
  const findAny = vi.fn<SocietyRepository['findAny']>().mockResolvedValue(current ?? undefined);
  const update = vi.fn<SocietyRepository['update']>().mockResolvedValue();
  const insert = vi.fn<SocietyRepository['insert']>().mockResolvedValue();
  const page = vi.fn<SocietyRepository['page']>().mockResolvedValue({ rows: [], total: 0 });
  const institutions = vi.fn<SocietyRepository['institutions']>().mockResolvedValue([]);
  const activeInstitutions = vi.fn<SocietyRepository['activeInstitutions']>().mockResolvedValue([]);
  const headCounts = vi.fn<InstitutionRepository['headCounts']>().mockResolvedValue(new Map());
  const record = vi.fn<AuditService['record']>().mockResolvedValue('audit-1');
  const endAccessInSociety = vi
    .fn<GrantDirectory['endAccessInSociety']>()
    .mockResolvedValue({ grantsRevoked: 2, sessionsEnded: 1 });
  const restoreAccessInSociety = vi
    .fn<GrantDirectory['restoreAccessInSociety']>()
    .mockResolvedValue(2);
  const granted: GrantedPerson = {
    id: 'owner-1',
    email: 'asha@example.com',
    displayName: 'Asha',
    seatNo: 1,
    created: true,
  };
  const addIn = vi.fn<SocietyOwnerService['addIn']>().mockResolvedValue(granted);
  const welcome = vi.fn<SocietyOwnerService['welcome']>();
  const societyOwners = vi.fn<GrantDirectory['societyOwners']>().mockResolvedValue([]);
  const outstanding = vi
    .fn<SocietyDues['outstanding']>()
    .mockResolvedValue(new Map<string, string>());
  const requireLogo = vi.fn<LogoFiles['requireLogo']>().mockResolvedValue();
  const logoUrls = vi
    .fn<LogoFiles['logoUrls']>()
    .mockImplementation((_tx, ids) =>
      Promise.resolve(new Map(ids.map((id) => [id, `https://cdn.test/${id}.png`]))),
    );
  const service = new SocietyService(
    { transaction } as unknown as DatabaseService,
    {
      find,
      findAny,
      update,
      insert,
      page,
      institutions,
      activeInstitutions,
    } as unknown as SocietyRepository,
    { headCounts } as unknown as InstitutionRepository,
    {
      describe: vi.fn<PersonDirectory['describe']>().mockResolvedValue(new Map()),
    } as unknown as PersonDirectory,
    { endAccessInSociety, restoreAccessInSociety, societyOwners } as unknown as GrantDirectory,
    { addIn, welcome } as unknown as SocietyOwnerService,
    { outstanding } as unknown as SocietyDues,
    { requireLogo, logoUrls } as unknown as LogoFiles,
    { record } as unknown as AuditService,
    new FixedClock('2026-10-26T10:00:00.000Z'),
  );
  return {
    service,
    transaction,
    find,
    update,
    insert,
    page,
    institutions,
    activeInstitutions,
    headCounts,
    societyOwners,
    outstanding,
    record,
    endAccessInSociety,
    restoreAccessInSociety,
    addIn,
    welcome,
    granted,
    requireLogo,
    logoUrls,
    tx,
  };
}

async function refusal(work: Promise<unknown>): Promise<AppException> {
  try {
    await work;
  } catch (error) {
    if (error instanceof AppException) return error;
    throw error;
  }
  throw new Error('expected a refusal');
}

const query = (overrides: Partial<ListSocietiesQueryDto> = {}) =>
  ({ page: 2, limit: 10, ...overrides }) as ListSocietiesQueryDto;

const patch = (body: Partial<UpdateSocietyDto> & { version: number }) => body as UpdateSocietyDto;

describe('SocietyService', () => {
  describe('who may act', () => {
    it.each([2, 3, null] as const)(
      'refuses a caller whose role is %s, before any database work',
      async (roleCode) => {
        const t = build();
        const error = await refusal(t.service.deactivate({ ...principal, roleCode }, 'society-1'));
        expect(error.status).toBe(403);
        expect(t.transaction).not.toHaveBeenCalled();
      },
    );
  });

  describe('acting as Super Admin in the Society it changes', () => {
    it('opens every change in that Society, so the audit entry may carry its ID', async () => {
      const t = build();
      await t.service.update(principal, 'society-1', patch({ version: 2, name: 'New' }));
      expect(t.transaction).toHaveBeenCalledWith(
        { personId: 'admin-1', roleCode: 1, societyId: 'society-1' },
        expect.any(Function),
      );
    });
  });

  describe('update', () => {
    it('refuses a stale version and says what the current one is', async () => {
      const t = build();
      const error = await refusal(
        t.service.update(principal, 'society-1', patch({ version: 1, name: 'Late' })),
      );
      expect(error).toMatchObject({
        status: HttpStatus.CONFLICT,
        code: 'VERSION_CONFLICT',
        options: { details: { currentVersion: 2 } },
      });
      expect(t.update).not.toHaveBeenCalled();
      expect(t.record).not.toHaveBeenCalled();
    });

    it('checks the version before the state, so a stale screen reloads first', async () => {
      const t = build(society({ status: 0, version: 5 }));
      const error = await refusal(
        t.service.update(principal, 'society-1', patch({ version: 2, name: 'x' })),
      );
      expect(error.code).toBe('VERSION_CONFLICT');
    });

    it('refuses a deactivated Society', async () => {
      const t = build(society({ status: 0 }));
      const error = await refusal(
        t.service.update(principal, 'society-1', patch({ version: 2, name: 'x' })),
      );
      expect(error).toMatchObject({ status: 409, code: 'INVALID_STATE' });
    });

    it('answers 404 for a Society that is not there', async () => {
      const t = build(null);
      const error = await refusal(
        t.service.update(principal, 'society-1', patch({ version: 1, name: 'x' })),
      );
      expect(error.status).toBe(404);
    });

    it('answers with what the Society owes, read in the same transaction, changed or not', async () => {
      const t = build();
      t.outstanding.mockResolvedValue(new Map([['society-1', '8000.00']]));
      const same = await t.service.update(
        principal,
        'society-1',
        patch({ version: 2, name: 'Sunrise', description: 'Old', email: null }),
      );
      expect(same.outstandingDuesAmount).toBe('8000.00');
      expect(t.outstanding).toHaveBeenCalledWith(t.tx, ['society-1']);

      t.find
        .mockResolvedValueOnce(society())
        .mockResolvedValueOnce(society({ version: 3, name: 'New' }));
      const changed = await t.service.update(
        principal,
        'society-1',
        patch({ version: 2, name: 'New' }),
      );
      expect(changed.outstandingDuesAmount).toBe('8000.00');
    });

    it('writes nothing, and keeps the version, when the request changes nothing', async () => {
      const t = build();
      const result = await t.service.update(
        principal,
        'society-1',
        patch({ version: 2, name: 'Sunrise', description: 'Old', email: null }),
      );
      expect(result.version).toBe(2);
      expect(t.update).not.toHaveBeenCalled();
      expect(t.record).not.toHaveBeenCalled();
    });

    it('writes only what differs, lower-cases the email, stamps the author and audits it', async () => {
      const t = build();
      t.find
        .mockResolvedValueOnce(society())
        .mockResolvedValueOnce(society({ version: 3, name: 'New' }));
      await t.service.update(
        principal,
        'society-1',
        patch({ version: 2, name: 'New', description: 'Old', email: 'Office@Sun.ORG' }),
      );
      expect(t.update).toHaveBeenCalledWith(t.tx, 'society-1', {
        name: 'New',
        email: 'office@sun.org',
        updated_by: 'admin-1',
      });
      expect(t.record).toHaveBeenCalledWith(
        t.tx,
        expect.objectContaining({
          action: 'society.update',
          societyId: 'society-1',
          institutionId: null,
          entityType: 'society',
          entityId: 'society-1',
          before: expect.objectContaining({ name: 'Sunrise' }),
          after: expect.objectContaining({ name: 'New' }),
        }),
      );
    });

    it('clears phone and address whole with null, and replaces them whole otherwise', async () => {
      const t = build(
        society({
          country_code: '91',
          phone_number: '9876543210',
          address_line_1: 'A',
          pincode: '1',
        }),
      );
      await t.service.update(
        principal,
        'society-1',
        patch({ version: 2, phone: null, address: { line2: 'B' } }),
      );
      expect(t.update).toHaveBeenCalledWith(t.tx, 'society-1', {
        country_code: null,
        phone_number: null,
        address_line_1: null,
        address_line_2: 'B',
        pincode: null,
        updated_by: 'admin-1',
      });
    });
  });

  describe('create', () => {
    it('maps a taken code, in any letter case, to 409 DUPLICATE on the code field', async () => {
      const t = build();
      t.insert.mockRejectedValue(
        Object.assign(new Error('duplicate key'), {
          code: '23505',
          constraint: 'uq_societies_code_ci',
        }),
      );
      const error = await refusal(t.service.create(principal, { name: 'X', code: 'sun' }));
      expect(error).toMatchObject({
        status: 409,
        code: 'DUPLICATE',
        options: { errors: [expect.objectContaining({ field: 'code', code: 'DUPLICATE' })] },
      });
    });

    it('lets any other database error through unchanged', async () => {
      const t = build();
      const failure = Object.assign(new Error('boom'), { code: '23505', constraint: 'uq_other' });
      t.insert.mockRejectedValue(failure);
      await expect(t.service.create(principal, { name: 'X', code: 'x' })).rejects.toBe(failure);
    });

    it('adds the first Owners in the same transaction and welcomes them after it', async () => {
      const t = build();
      const first = { email: 'asha@example.com' };
      const second = { email: 'ravi@example.com', firstName: 'Ravi' };
      const created = await t.service.create(principal, {
        name: 'X',
        code: 'x',
        owners: [first, second],
      });
      expect(t.addIn).toHaveBeenCalledTimes(2);
      expect(t.addIn).toHaveBeenNthCalledWith(1, t.tx, principal, expect.anything(), first);
      expect(t.addIn).toHaveBeenNthCalledWith(2, t.tx, principal, expect.anything(), second);
      expect(t.welcome).toHaveBeenCalledTimes(2);
      expect(created).toMatchObject({ institutions: [], owners: [] });
    });

    it('names the Owner in the body whose email is taken', async () => {
      const t = build();
      t.addIn
        .mockResolvedValueOnce(t.granted)
        .mockRejectedValueOnce(duplicateOn('email'))
        .mockRejectedValueOnce(new Error('boom'));
      const owners = [{ email: 'a@example.com' }, { email: 'a@example.com' }];
      const taken = await refusal(t.service.create(principal, { name: 'X', code: 'x', owners }));
      expect(taken).toMatchObject({
        status: 409,
        code: 'DUPLICATE',
        options: { errors: [expect.objectContaining({ field: 'owners[1].email' })] },
      });
      t.addIn.mockReset().mockRejectedValue(new Error('boom'));
      await expect(
        t.service.create(principal, { name: 'X', code: 'x', owners: [owners[0]!] }),
      ).rejects.toThrow('boom');
    });

    it('names the Owner in the body who holds the other platform role', async () => {
      const t = build();
      t.addIn.mockRejectedValueOnce(AppException.conflict('ROLE_CONFLICT'));
      const owners = [{ email: 'a@example.com' }];
      const refused = await refusal(t.service.create(principal, { name: 'X', code: 'x', owners }));
      expect(refused).toMatchObject({
        status: 409,
        code: 'ROLE_CONFLICT',
        options: {
          errors: [expect.objectContaining({ field: 'owners[0].email', code: 'ROLE_CONFLICT' })],
        },
      });
    });

    it('adds no Owner when none are named', async () => {
      const t = build();
      await t.service.create(principal, { name: 'X', code: 'x' });
      expect(t.addIn).not.toHaveBeenCalled();
      expect(t.welcome).not.toHaveBeenCalled();
    });

    it('stamps the author on a new row, in the Society named by its own new ID', async () => {
      const t = build();
      await t.service.create(principal, { name: 'X', code: 'x' });
      const [, values] = t.insert.mock.calls[0]!;
      expect(values).toMatchObject({
        name: 'X',
        code: 'x',
        created_by: 'admin-1',
        updated_by: 'admin-1',
      });
      const tenant = t.transaction.mock.calls[0]![0];
      expect(tenant.societyId).toBe(values.id);
    });
  });

  describe('deactivate', () => {
    it('ends the Society’s access in the same transaction and audits the counts', async () => {
      const t = build();
      await expect(t.service.deactivate(principal, 'society-1')).resolves.toEqual({
        id: 'society-1',
        status: 0,
      });
      expect(t.update).toHaveBeenCalledWith(t.tx, 'society-1', {
        status: 0,
        updated_by: 'admin-1',
      });
      expect(t.endAccessInSociety).toHaveBeenCalledWith(
        t.tx,
        'society-1',
        'admin-1',
        SOCIETY_DEACTIVATED,
        new Date('2026-10-26T10:00:00.000Z'),
      );
      expect(t.record).toHaveBeenCalledWith(
        t.tx,
        expect.objectContaining({
          action: 'society.deactivate',
          before: { status: 1 },
          after: { status: 0, grantsRevoked: 2, sessionsEnded: 1 },
        }),
      );
    });

    it('refuses a Society that is already deactivated, without touching access', async () => {
      const t = build(society({ status: 0 }));
      const error = await refusal(t.service.deactivate(principal, 'society-1'));
      expect(error.code).toBe('INVALID_STATE');
      expect(t.endAccessInSociety).not.toHaveBeenCalled();
    });
  });

  describe('reactivate', () => {
    it('gives the access back in the same transaction, except at deactivated Institutions', async () => {
      const t = build(society({ status: 0 }));
      t.institutions.mockResolvedValue([institution('open', 1), institution('closed', 0)]);
      await expect(t.service.reactivate(principal, 'society-1')).resolves.toEqual({
        id: 'society-1',
        status: 1,
      });
      expect(t.transaction).toHaveBeenCalledWith(
        { personId: 'admin-1', roleCode: 1, societyId: 'society-1' },
        expect.any(Function),
      );
      expect(t.find).toHaveBeenCalledWith(t.tx, 'society-1', true);
      expect(t.update).toHaveBeenCalledWith(t.tx, 'society-1', {
        status: 1,
        updated_by: 'admin-1',
      });
      expect(t.restoreAccessInSociety).toHaveBeenCalledWith(
        t.tx,
        'society-1',
        SOCIETY_DEACTIVATED,
        ['closed'],
      );
      expect(t.record).toHaveBeenCalledWith(
        t.tx,
        expect.objectContaining({
          action: 'society.reactivate',
          before: { status: 0 },
          after: { status: 1, grantsRestored: 2 },
        }),
      );
    });

    it('refuses an active Society, without touching access', async () => {
      const t = build();
      const error = await refusal(t.service.reactivate(principal, 'society-1'));
      expect(error).toMatchObject({ status: 409, code: 'INVALID_STATE' });
      expect(t.update).not.toHaveBeenCalled();
      expect(t.restoreAccessInSociety).not.toHaveBeenCalled();
    });

    it.each([
      ['scheduled', 1],
      ['running', 2],
    ])('refuses a Society whose deletion is %s, without touching access', async (_name, state) => {
      const t = build(society({ status: 0, deletion_status: state }));
      const error = await refusal(t.service.reactivate(principal, 'society-1'));
      expect(error).toMatchObject({ status: 409, code: 'INVALID_STATE' });
      expect(t.update).not.toHaveBeenCalled();
      expect(t.restoreAccessInSociety).not.toHaveBeenCalled();
    });

    it('answers 404 for a Society that is not there', async () => {
      const t = build(null);
      const error = await refusal(t.service.reactivate(principal, 'society-1'));
      expect(error.status).toBe(404);
    });
  });

  describe('list', () => {
    it('sorts by name unless asked, and pages by offset', async () => {
      const t = build();
      await t.service.list(principal, query());
      expect(t.page).toHaveBeenCalledWith(
        t.tx,
        { q: undefined, statuses: undefined, blocked: undefined, deleted: undefined },
        [{ field: 'name', direction: 'asc' }],
        10,
        10,
      );
    });

    it('shows what each Society still owes, and 0.00 for one that owes nothing', async () => {
      const t = build();
      t.page.mockResolvedValue({
        rows: [society({ id: 'society-1' }), society({ id: 'society-2' })],
        total: 2,
      });
      t.outstanding.mockResolvedValue(new Map([['society-2', '19500.00']]));
      const result = await t.service.list(principal, query());
      expect(t.outstanding).toHaveBeenCalledWith(t.tx, ['society-1', 'society-2']);
      expect(result.data.map((line) => line.outstandingDuesAmount)).toEqual(['0.00', '19500.00']);
    });

    it('shows each Society’s logo, asking only for those that have one', async () => {
      const t = build();
      t.page.mockResolvedValue({
        rows: [society({ id: 'society-1' }), society({ id: 'society-2', logo_file_id: 'logo-2' })],
        total: 2,
      });
      t.logoUrls.mockResolvedValue(new Map([['society-2', 'https://cdn.test/logo-2']]));
      const result = await t.service.list(principal, query());
      expect(t.logoUrls).toHaveBeenCalledWith(t.tx, ['society-2']);
      expect(result.data.map((line) => line.logoUrl)).toEqual([null, 'https://cdn.test/logo-2']);
    });

    it('asks for no logo when no Society on the page has one', async () => {
      const t = build();
      await t.service.list(principal, query());
      expect(t.logoUrls).not.toHaveBeenCalled();
    });

    it('gives each Society the people of its active Institutions, and zero for one that has none', async () => {
      const t = build();
      t.page.mockResolvedValue({
        rows: [society({ id: 'society-1' }), society({ id: 'society-2' })],
        total: 2,
      });
      t.activeInstitutions.mockResolvedValue([
        { id: 'i1', society_id: 'society-1' },
        { id: 'i2', society_id: 'society-1' },
      ]);
      t.headCounts.mockResolvedValue(
        new Map([
          ['i1', { activeStudents: 200, activeStaff: 12 }],
          ['i2', { activeStudents: 80, activeStaff: 7 }],
        ]),
      );
      const result = await t.service.list(principal, query());
      expect(t.activeInstitutions).toHaveBeenCalledWith(t.tx, ['society-1', 'society-2']);
      expect(t.headCounts).toHaveBeenCalledWith(t.tx, ['i1', 'i2']);
      expect(result.data).toMatchObject([
        { activeStudents: 280, activeStaff: 19 },
        { activeStudents: 0, activeStaff: 0 },
      ]);
    });

    it('refuses a sort field the list does not offer', async () => {
      const t = build();
      const error = await refusal(t.service.list(principal, query({ sort: 'email' })));
      expect(error).toMatchObject({ status: 400, code: 'INVALID_SORT' });
    });
  });

  describe('get (PLT-04)', () => {
    it('shows the Society with its Institutions and their blocked sections, and its Owners', async () => {
      const t = build(society({ owners_blocked: true }));
      t.institutions.mockResolvedValueOnce([
        {
          id: 'i1',
          code: 'A',
          name: 'Alpha',
          status: 1,
          staff_blocked: true,
          students_blocked: false,
        },
      ]);
      t.societyOwners.mockResolvedValueOnce([
        { id: 'owner-1', displayName: 'Asha', email: 'asha@example.com', accountStatus: 1 },
      ]);
      t.headCounts.mockResolvedValueOnce(
        new Map([['i1', { activeStudents: 200, activeStaff: 12 }]]),
      );
      const detail = await t.service.get(principal, 'society-1');
      expect(t.headCounts).toHaveBeenCalledWith(t.tx, ['i1']);
      expect(detail).toMatchObject({
        id: 'society-1',
        blockedSections: ['owners'],
        activeStudents: 200,
        activeStaff: 12,
        institutions: [
          { id: 'i1', blockedSections: ['staff'], activeStudents: 200, activeStaff: 12 },
        ],
        owners: [{ id: 'owner-1' }],
        outstandingDuesAmount: '0.00',
      });
    });

    it('shows what the Society still owes BravyNix', async () => {
      const t = build(society());
      t.outstanding.mockResolvedValue(new Map([['society-1', '8000.00']]));
      expect((await t.service.get(principal, 'society-1')).outstandingDuesAmount).toBe('8000.00');
      expect(t.outstanding).toHaveBeenCalledWith(t.tx, ['society-1']);
    });

    it('answers 404 for an unknown Society', async () => {
      const t = build(null);
      expect((await refusal(t.service.get(principal, 'society-1'))).status).toBe(404);
    });
  });

  describe('logo', () => {
    it('shows the logo in PLT-04, and none for a Society without one, asking for nothing', async () => {
      const t = build(society({ logo_file_id: 'logo-1' }));
      expect(await t.service.get(principal, 'society-1')).toMatchObject({
        logoFileId: 'logo-1',
        logoUrl: 'https://cdn.test/society-1.png',
      });
      expect(t.logoUrls).toHaveBeenCalledWith(t.tx, ['society-1']);
      const none = build(society());
      expect((await none.service.get(principal, 'society-1')).logoUrl).toBeNull();
      expect(none.logoUrls).not.toHaveBeenCalled();
    });

    it('shows a logo whose file is no longer Ready as none', async () => {
      const t = build(society({ logo_file_id: 'logo-1' }));
      t.logoUrls.mockResolvedValueOnce(new Map());
      expect((await t.service.get(principal, 'society-1')).logoUrl).toBeNull();
    });

    it('keeps the logo in the answer to a profile edit', async () => {
      const t = build(society({ logo_file_id: 'logo-1' }));
      const result = await t.service.update(
        principal,
        'society-1',
        patch({ version: 2, name: 'New' }),
      );
      expect(result.logoUrl).toBe('https://cdn.test/society-1.png');
    });
  });

  describe('setLogo (PLT-48)', () => {
    it('checks the file is this Society’s logo, sets it in the Society, and audits only the logo', async () => {
      const t = build();
      t.find
        .mockResolvedValueOnce(society())
        .mockResolvedValueOnce(society({ logo_file_id: 'logo-1', version: 3 }));
      t.outstanding.mockResolvedValue(new Map([['society-1', '10.00']]));
      const result = await t.service.setLogo(principal, 'society-1', { logoFileId: 'logo-1' });
      expect(t.transaction).toHaveBeenCalledWith(
        { personId: 'admin-1', roleCode: 1, societyId: 'society-1' },
        expect.any(Function),
      );
      expect(t.find).toHaveBeenNthCalledWith(1, t.tx, 'society-1', true);
      expect(t.requireLogo).toHaveBeenCalledWith(
        t.tx,
        'logo-1',
        { societyId: 'society-1', institutionId: null },
        'logoFileId',
      );
      expect(t.update).toHaveBeenCalledWith(t.tx, 'society-1', {
        logo_file_id: 'logo-1',
        updated_by: 'admin-1',
      });
      expect(t.record).toHaveBeenCalledWith(t.tx, {
        action: 'society.update',
        institutionId: null,
        societyId: 'society-1',
        entityType: 'society',
        entityId: 'society-1',
        before: { logo_file_id: null },
        after: { logo_file_id: 'logo-1' },
      });
      expect(result).toMatchObject({
        logoFileId: 'logo-1',
        logoUrl: 'https://cdn.test/society-1.png',
        outstandingDuesAmount: '10.00',
        version: 3,
      });
    });

    it('takes the logo off with null, without checking a file', async () => {
      const t = build();
      t.find
        .mockResolvedValueOnce(society({ logo_file_id: 'logo-1' }))
        .mockResolvedValueOnce(society());
      const result = await t.service.setLogo(principal, 'society-1', { logoFileId: null });
      expect(t.requireLogo).not.toHaveBeenCalled();
      expect(t.update).toHaveBeenCalledWith(t.tx, 'society-1', {
        logo_file_id: null,
        updated_by: 'admin-1',
      });
      expect(result).toMatchObject({ logoFileId: null, logoUrl: null });
    });

    it('writes nothing for the logo it already has', async () => {
      const t = build(society({ logo_file_id: 'logo-1' }));
      const result = await t.service.setLogo(principal, 'society-1', { logoFileId: 'logo-1' });
      expect(t.update).not.toHaveBeenCalled();
      expect(t.record).not.toHaveBeenCalled();
      expect(result.logoUrl).toBe('https://cdn.test/society-1.png');
    });

    it('writes nothing when the file is refused', async () => {
      const t = build();
      t.requireLogo.mockRejectedValueOnce(AppException.notFound());
      expect(
        (await refusal(t.service.setLogo(principal, 'society-1', { logoFileId: 'x' }))).status,
      ).toBe(404);
      expect(t.update).not.toHaveBeenCalled();
    });

    it('refuses a deactivated Society, one that is gone, and a caller who is not Super Admin', async () => {
      expect(
        (
          await refusal(
            build(society({ status: 0 })).service.setLogo(principal, 'society-1', {
              logoFileId: null,
            }),
          )
        ).status,
      ).toBe(409);
      expect(
        (await refusal(build(null).service.setLogo(principal, 'society-1', { logoFileId: null })))
          .status,
      ).toBe(404);
      const owner = build();
      expect(
        (
          await refusal(
            owner.service.setLogo({ ...principal, roleCode: 2 }, 'society-1', { logoFileId: null }),
          )
        ).status,
      ).toBe(403);
      expect(owner.transaction).not.toHaveBeenCalled();
    });
  });
});
