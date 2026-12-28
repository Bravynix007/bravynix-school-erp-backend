import { BlockSection } from '../../common/auth/block-section.js';
import type { Principal } from '../../common/auth/access-token-verifier.js';
import { AppException } from '../../common/http/app-exception.js';
import { FixedClock } from '../../common/time/clock.js';
import type { AuditService } from '../audit/index.js';
import type { DatabaseService, TenantContext, Tx } from '../database/index.js';
import type { GrantDirectory, PersonDirectory } from '../identity/index.js';
import type { MasterReferences } from '../masters/index.js';
import type { CreateInstitutionDto, UpdateInstitutionDto } from './institution.dto.js';
import type { InstitutionRepository, InstitutionRow } from './institution.repository.js';
import type { LogoFiles } from './logo-files.js';
import { INSTITUTION_DEACTIVATED, InstitutionService } from './institution.service.js';
import type { ScopeService } from './scope.service.js';
import type { SocietyRepository, SocietyRow } from './society.repository.js';

const caller = (roleCode: Principal['roleCode'], societyId: string | null = null): Principal => ({
  personId: 'person-1',
  sessionId: 'session-1',
  roleCode,
  societyId,
  clientType: roleCode === 1 ? 'console' : 'mobile',
  viaSupportAccess: false,
  displayName: null,
});
const owner = caller(2, 'society-1');

const institution = (overrides: Partial<InstitutionRow> = {}): InstitutionRow => ({
  id: 'inst-1',
  created_at: new Date('2026-10-01T00:00:00.000Z'),
  created_by: 'person-1',
  updated_at: new Date('2026-10-01T00:00:00.000Z'),
  updated_by: 'person-1',
  version: 2,
  status: 1,
  society_id: 'society-1',
  society_name: 'Sunrise',
  society_status: 1,
  name: 'Green Valley',
  code: 'GVS',
  place: 'Old Town',
  board_code: null,
  affiliation_number: null,
  gstin: null,
  email: null,
  country_code: null,
  phone_number: null,
  telephone: null,
  address_line_1: '12 Lake Road',
  address_line_2: null,
  pincode: null,
  country_id: null,
  state_id: null,
  city_id: null,
  latitude: null,
  longitude: null,
  logo_file_id: null,
  deleted_at: null,
  ...overrides,
});

function build(
  current: InstitutionRow | null = institution(),
  society: Partial<SocietyRow> | null = { status: 1 },
) {
  const tx = {} as Tx;
  const transaction = vi.fn<DatabaseService['transaction']>((_tenant, work) => work(tx));
  const find = vi.fn<InstitutionRepository['find']>().mockResolvedValue(current ?? undefined);
  const update = vi.fn<InstitutionRepository['update']>().mockResolvedValue();
  const insert = vi.fn<InstitutionRepository['insert']>().mockResolvedValue();
  const activeAmong = vi.fn<InstitutionRepository['activeAmong']>().mockResolvedValue([]);
  const page = vi.fn<InstitutionRepository['page']>().mockResolvedValue({ rows: [], total: 0 });
  const findWithBlocks = vi
    .fn<InstitutionRepository['findWithBlocks']>()
    .mockResolvedValue(
      current ? { ...current, staff_blocked: false, students_blocked: true } : undefined,
    );
  const offeredIds = vi.fn<InstitutionRepository['offeredIds']>().mockResolvedValue([]);
  const headCounts = vi
    .fn<InstitutionRepository['headCounts']>()
    .mockImplementation((_tx, ids) =>
      Promise.resolve(new Map(ids.map((id) => [id, { activeStudents: 40, activeStaff: 5 }]))),
    );
  const offer = vi.fn<InstitutionRepository['offer']>().mockResolvedValue();
  const withdraw = vi.fn<InstitutionRepository['withdraw']>().mockResolvedValue();
  const requirePlace = vi.fn<MasterReferences['requirePlace']>().mockResolvedValue();
  const requireAllShown = vi.fn<MasterReferences['requireAllShown']>().mockResolvedValue();
  const classCategories = vi
    .fn<MasterReferences['classCategories']>()
    .mockImplementation((_tx, ids) =>
      Promise.resolve(ids.map((id) => ({ id, code: `C-${id}`, name: `Category ${id}` }))),
    );
  const findSociety = vi.fn<SocietyRepository['find']>().mockResolvedValue(society as SocietyRow);
  const record = vi.fn<AuditService['record']>().mockResolvedValue('audit-1');
  const requireLogo = vi.fn<LogoFiles['requireLogo']>().mockResolvedValue();
  const logoUrls = vi
    .fn<LogoFiles['logoUrls']>()
    .mockImplementation((_tx, ids) =>
      Promise.resolve(new Map(ids.map((id) => [id, `https://cdn.test/${id}.png`]))),
    );
  const endAdminAccessInInstitution = vi
    .fn<GrantDirectory['endAdminAccessInInstitution']>()
    .mockResolvedValue(2);
  const tenant: TenantContext = {
    personId: 'person-1',
    roleCode: 2,
    societyId: 'society-1',
    institutionIds: ['inst-1'],
  };
  const requireInstitution = vi
    .fn<ScopeService['requireInstitution']>()
    .mockResolvedValue({ institutionId: 'inst-1', societyId: 'society-1', tenant });
  const forPrincipal = vi.fn<ScopeService['forPrincipal']>().mockResolvedValue({
    personId: 'person-1',
    roleCode: 2,
    societyId: 'society-1',
    institutions: [{ id: 'inst-1', staffBlocked: false }],
    tenant,
  });
  const service = new InstitutionService(
    { transaction } as unknown as DatabaseService,
    {
      find,
      update,
      insert,
      activeAmong,
      page,
      findWithBlocks,
      headCounts,
      offeredIds,
      offer,
      withdraw,
    } as unknown as InstitutionRepository,
    { find: findSociety } as unknown as SocietyRepository,
    { requirePlace, requireAllShown, classCategories } as unknown as MasterReferences,
    { requireInstitution, forPrincipal } as unknown as ScopeService,
    {
      describe: vi.fn<PersonDirectory['describe']>().mockResolvedValue(new Map()),
    } as unknown as PersonDirectory,
    { endAdminAccessInInstitution } as unknown as GrantDirectory,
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
    activeAmong,
    page,
    findWithBlocks,
    offeredIds,
    offer,
    withdraw,
    requirePlace,
    requireAllShown,
    record,
    endAdminAccessInInstitution,
    requireInstitution,
    forPrincipal,
    requireLogo,
    logoUrls,
    tx,
    tenant,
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

const patch = (body: Partial<UpdateInstitutionDto> & { version: number }) =>
  body as UpdateInstitutionDto;
const creation = (body: Partial<CreateInstitutionDto> = {}) =>
  ({ name: 'X', code: 'x', address: { line1: 'a' }, ...body }) as CreateInstitutionDto;

describe('InstitutionService', () => {
  describe('create: which Society', () => {
    it('is the Owner’s own, and an Owner with none is refused', async () => {
      const t = build();
      expect((await refusal(t.service.create(caller(2), creation()))).status).toBe(403);
      expect(t.transaction).not.toHaveBeenCalled();
    });

    it('uses an Owner’s own Society, in a context that names the new Institution', async () => {
      const t = build();
      await t.service.create(owner, creation());
      const [, values] = t.insert.mock.calls[0]!;
      expect(values).toMatchObject({
        society_id: 'society-1',
        name: 'X',
        code: 'x',
        address_line_1: 'a',
        created_by: 'person-1',
        updated_by: 'person-1',
      });
      expect(t.transaction.mock.calls[0]![0]).toEqual({
        personId: 'person-1',
        roleCode: 2,
        societyId: 'society-1',
        institutionIds: [values.id],
      });
    });

    it('answers 404 for a Society that is not there and 409 for a deactivated one', async () => {
      const none = build(institution(), null);
      expect((await refusal(none.service.create(owner, creation()))).status).toBe(404);
      const gone = build(institution(), { status: 0 });
      const error = await refusal(gone.service.create(owner, creation()));
      expect(error).toMatchObject({ status: 409, code: 'INVALID_STATE' });
      expect(gone.insert).not.toHaveBeenCalled();
    });

    it('maps a taken code to 409 DUPLICATE on the code field, and lets other errors through', async () => {
      const t = build();
      t.insert.mockRejectedValueOnce(
        Object.assign(new Error('duplicate'), {
          code: '23505',
          constraint: 'uq_institutions_society_code',
        }),
      );
      const error = await refusal(t.service.create(owner, creation()));
      expect(error).toMatchObject({ status: 409, code: 'DUPLICATE' });
      const failure = Object.assign(new Error('boom'), { code: '23505', constraint: 'uq_other' });
      t.insert.mockRejectedValueOnce(failure);
      await expect(t.service.create(owner, creation())).rejects.toBe(failure);
    });

    it('stores a location as exact 6-decimal text', async () => {
      const t = build();
      await t.service.create(
        owner,
        creation({ location: { latitude: 12.5, longitude: -77.123456 } }),
      );
      expect(t.insert.mock.calls[0]![1]).toMatchObject({
        latitude: '12.500000',
        longitude: '-77.123456',
      });
    });
  });

  describe('the place and the classes offered', () => {
    it('checks the place and the categories before anything is written, and offers each once', async () => {
      const t = build();
      await t.service.create(
        owner,
        creation({
          address: { line1: 'a', countryId: 'c1', stateId: 's1' },
          classesOffered: ['k1', 'k2'],
        }),
      );
      expect(t.requirePlace).toHaveBeenCalledWith(
        t.tx,
        { line1: 'a', countryId: 'c1', stateId: 's1' },
        'address',
      );
      expect(t.requireAllShown).toHaveBeenCalledWith(t.tx, 'class_categories', [
        { id: 'k1', field: 'classesOffered[0]' },
        { id: 'k2', field: 'classesOffered[1]' },
      ]);
      expect(t.insert.mock.calls[0]![1]).toMatchObject({
        country_id: 'c1',
        state_id: 's1',
        city_id: null,
      });
      expect(t.offer).toHaveBeenCalledWith(t.tx, [
        expect.objectContaining({
          institution_id: t.insert.mock.calls[0]![1].id,
          class_category_id: 'k1',
        }),
        expect.objectContaining({ class_category_id: 'k2' }),
      ]);
    });

    it('writes nothing when a place is refused', async () => {
      const t = build();
      t.requirePlace.mockRejectedValueOnce(AppException.notFound());
      expect((await refusal(t.service.create(owner, creation()))).status).toBe(404);
      expect(t.insert).not.toHaveBeenCalled();
      expect(t.offer).not.toHaveBeenCalled();
    });

    it('adds and takes away only the difference, and a change of the classes alone is a change', async () => {
      const t = build();
      t.offeredIds.mockResolvedValue(['k1', 'k2']);
      await t.service.update(owner, 'inst-1', patch({ version: 2, classesOffered: ['k2', 'k3'] }));
      expect(t.requireAllShown).toHaveBeenLastCalledWith(t.tx, 'class_categories', [
        { id: 'k3', field: 'classesOffered[1]' },
      ]);
      expect(t.withdraw).toHaveBeenCalledWith(t.tx, 'inst-1', ['k1']);
      expect(t.offer).toHaveBeenCalledWith(t.tx, [
        expect.objectContaining({ class_category_id: 'k3', society_id: 'society-1' }),
      ]);
      expect(t.update).toHaveBeenCalledWith(t.tx, 'inst-1', { updated_by: 'person-1' });
      expect(t.record).toHaveBeenCalledWith(
        t.tx,
        expect.objectContaining({
          before: expect.objectContaining({ classes_offered: ['k1', 'k2'] }),
        }),
      );
    });

    it('answers 409 CATEGORY_IN_USE when the database refuses to untick a category a class is in', async () => {
      const t = build();
      t.offeredIds.mockResolvedValue(['k1']);
      t.withdraw.mockRejectedValueOnce(
        Object.assign(new Error('fk'), {
          code: '23503',
          constraint: 'fk_classes_offered_category',
        }),
      );
      const error = await refusal(
        t.service.update(owner, 'inst-1', patch({ version: 2, classesOffered: ['k2'] })),
      );
      expect(error).toMatchObject({ status: 409, code: 'CATEGORY_IN_USE' });
      expect(error.options.errors).toEqual([expect.objectContaining({ field: 'classesOffered' })]);
      const other = new Error('boom');
      t.withdraw.mockRejectedValueOnce(other);
      await expect(
        t.service.update(owner, 'inst-1', patch({ version: 2, classesOffered: ['k2'] })),
      ).rejects.toBe(other);
    });

    it('writes nothing for the classes it already has, in any order', async () => {
      const t = build();
      t.offeredIds.mockResolvedValue(['k1', 'k2']);
      await t.service.update(owner, 'inst-1', patch({ version: 2, classesOffered: ['k2', 'k1'] }));
      expect(t.update).not.toHaveBeenCalled();
      expect(t.offer).not.toHaveBeenCalled();
      expect(t.withdraw).not.toHaveBeenCalled();
      expect(t.record).not.toHaveBeenCalled();
    });

    it('checks the place only when the address moves it', async () => {
      const t = build(institution({ country_id: 'c1', state_id: 's1' }));
      await t.service.update(
        owner,
        'inst-1',
        patch({ version: 2, address: { line1: 'New road', countryId: 'c1', stateId: 's1' } }),
      );
      expect(t.requirePlace).not.toHaveBeenCalled();
      await t.service.update(
        owner,
        'inst-1',
        patch({ version: 2, address: { line1: '12 Lake Road', countryId: 'c1', stateId: 's2' } }),
      );
      expect(t.requirePlace).toHaveBeenCalledOnce();
      // The stored place goes with it, so parts that are not new are not checked as shown again.
      expect(t.requirePlace).toHaveBeenCalledWith(
        t.tx,
        expect.objectContaining({ stateId: 's2' }),
        'address',
        { countryId: 'c1', stateId: 's1', cityId: null },
      );
    });

    it('names the position in the request when a category beside one it already has is hidden', async () => {
      const t = build();
      t.offeredIds.mockResolvedValue(['k1']);
      await t.service.update(owner, 'inst-1', patch({ version: 2, classesOffered: ['k1', 'k9'] }));
      expect(t.requireAllShown).toHaveBeenLastCalledWith(t.tx, 'class_categories', [
        { id: 'k9', field: 'classesOffered[1]' },
      ]);
    });
  });

  describe('which context a change runs in', () => {
    it('gives an Owner the context of the scope check, so a stranger’s Institution is 404 and one whose staff are blocked 423', async () => {
      const t = build();
      t.requireInstitution.mockRejectedValueOnce(AppException.notFound());
      expect((await refusal(t.service.update(owner, 'inst-9', patch({ version: 1 })))).status).toBe(
        404,
      );
      t.requireInstitution.mockRejectedValueOnce(AppException.sectionBlocked(BlockSection.Staff));
      expect((await refusal(t.service.deactivate(owner, 'inst-1'))).status).toBe(423);
      await t.service.update(owner, 'inst-1', patch({ version: 2, name: 'New' }));
      expect(t.transaction).toHaveBeenLastCalledWith(t.tenant, expect.any(Function));
    });
  });

  describe('update', () => {
    it('refuses a stale version first, then a deactivated Institution', async () => {
      const stale = build(institution({ status: 0, version: 5 }));
      const error = await refusal(
        stale.service.update(owner, 'inst-1', patch({ version: 2, name: 'x' })),
      );
      expect(error.code).toBe('VERSION_CONFLICT');
      const gone = build(institution({ status: 0 }));
      const inactive = await refusal(
        gone.service.update(owner, 'inst-1', patch({ version: 2, name: 'x' })),
      );
      expect(inactive).toMatchObject({ status: 409, code: 'INVALID_STATE' });
    });

    it('writes nothing, and keeps the version, when the request changes nothing', async () => {
      const t = build();
      const result = await t.service.update(
        owner,
        'inst-1',
        patch({
          version: 2,
          name: 'Green Valley',
          place: 'Old Town',
          address: { line1: '12 Lake Road' },
        }),
      );
      expect(result.version).toBe(2);
      expect(t.update).not.toHaveBeenCalled();
      expect(t.record).not.toHaveBeenCalled();
    });

    it('writes only what differs, stamps the author and audits before and after', async () => {
      const t = build();
      t.find
        .mockResolvedValueOnce(institution())
        .mockResolvedValueOnce(institution({ version: 3, name: 'New' }));
      await t.service.update(
        owner,
        'inst-1',
        patch({ version: 2, name: 'New', place: 'Old Town', boardCode: 3 }),
      );
      expect(t.update).toHaveBeenCalledWith(t.tx, 'inst-1', {
        name: 'New',
        board_code: 3,
        updated_by: 'person-1',
      });
      expect(t.record).toHaveBeenCalledWith(
        t.tx,
        expect.objectContaining({
          action: 'institution.update',
          societyId: 'society-1',
          institutionId: 'inst-1',
          entityType: 'institution',
          before: expect.objectContaining({ name: 'Green Valley' }),
          after: expect.objectContaining({ name: 'New' }),
        }),
      );
    });

    it('clears the location whole with null', async () => {
      const t = build(institution({ latitude: '1.000000', longitude: '2.000000' }));
      await t.service.update(owner, 'inst-1', patch({ version: 2, location: null }));
      expect(t.update).toHaveBeenCalledWith(t.tx, 'inst-1', {
        latitude: null,
        longitude: null,
        updated_by: 'person-1',
      });
    });
  });

  describe('deactivate', () => {
    it('ends the Admin grants in the same transaction and audits how many', async () => {
      const t = build();
      await expect(t.service.deactivate(owner, 'inst-1')).resolves.toEqual({
        id: 'inst-1',
        status: 0,
      });
      expect(t.update).toHaveBeenCalledWith(t.tx, 'inst-1', { status: 0, updated_by: 'person-1' });
      expect(t.endAdminAccessInInstitution).toHaveBeenCalledWith(
        t.tx,
        'inst-1',
        'person-1',
        INSTITUTION_DEACTIVATED,
        new Date('2026-10-26T10:00:00.000Z'),
      );
      expect(t.record).toHaveBeenCalledWith(
        t.tx,
        expect.objectContaining({
          action: 'institution.deactivate',
          before: { status: 1 },
          after: { status: 0, grantsRevoked: 2 },
        }),
      );
    });

    it('refuses an Institution that is already deactivated, without touching grants', async () => {
      const t = build(institution({ status: 0 }));
      expect((await refusal(t.service.deactivate(owner, 'inst-1'))).code).toBe('INVALID_STATE');
      expect(t.endAdminAccessInInstitution).not.toHaveBeenCalled();
    });
  });

  describe('options (INS-01)', () => {
    it('asks for the Institutions in the caller’s scope, in the caller’s context', async () => {
      const t = build();
      const result = await t.service.options(owner);
      expect(t.activeAmong).toHaveBeenCalledWith(t.tx, 'society-1', ['inst-1']);
      expect(result.data).toEqual([]);
      expect(result.options.meta).toBeNull();
    });

    it('answers an empty list, with no query, to a caller with no Society', async () => {
      const t = build();
      t.forPrincipal.mockResolvedValueOnce({
        personId: 'person-1',
        roleCode: 4,
        societyId: null,
        institutions: [],
        tenant: {},
      });
      const result = await t.service.options(caller(4));
      expect(result.data).toEqual([]);
      expect(t.transaction).not.toHaveBeenCalled();
    });
  });

  describe('get (INS-03)', () => {
    it('reads the Institution in the context the scope check narrowed to', async () => {
      const t = build();
      const result = await t.service.get(owner, 'inst-1');
      expect(t.requireInstitution).toHaveBeenCalledWith(owner, 'inst-1');
      expect(t.find).toHaveBeenCalledWith(t.tx, 'inst-1');
      expect(result).toMatchObject({ id: 'inst-1', societyId: 'society-1' });
    });

    it('answers 404 when the row is gone', async () => {
      const t = build(null);
      expect((await refusal(t.service.get(owner, 'inst-1'))).status).toBe(404);
    });
  });

  describe('platformGet (PLT-45)', () => {
    it('reads any Society’s Institution as Super Admin, with the Society’s name and the blocked sections', async () => {
      const t = build();
      const result = await t.service.platformGet(caller(1), 'inst-1');
      expect(t.transaction).toHaveBeenCalledWith(
        expect.objectContaining({ personId: 'person-1', roleCode: 1 }),
        expect.any(Function),
      );
      expect(t.findWithBlocks).toHaveBeenCalledWith(t.tx, 'inst-1');
      // The classes offered are read inside the Institution's own scope.
      expect(t.transaction).toHaveBeenLastCalledWith(
        expect.objectContaining({ societyId: 'society-1', institutionIds: ['inst-1'] }),
        expect.any(Function),
      );
      expect(result).toMatchObject({
        id: 'inst-1',
        societyId: 'society-1',
        societyName: 'Sunrise',
        societyStatus: 1,
        name: 'Green Valley',
        status: 1,
        version: 2,
        blockedSections: ['students'],
        address: { line1: '12 Lake Road', line2: null, pincode: null },
        activeStudents: 40,
        activeStaff: 5,
      });
    });

    it('answers 404 when there is no such Institution', async () => {
      const t = build(null);
      expect((await refusal(t.service.platformGet(caller(1), 'inst-1'))).status).toBe(404);
    });
  });

  describe('list (PLT-19)', () => {
    it('pages across Societies as Super Admin, with the blocked filter, and names the blocked sections', async () => {
      const t = build();
      t.page.mockResolvedValueOnce({
        rows: [{ ...institution(), staff_blocked: true, students_blocked: false }],
        total: 1,
      });
      const result = await t.service.list(caller(1), {
        page: 1,
        limit: 20,
        blocked: true,
      } as Parameters<InstitutionService['list']>[1]);
      expect(t.page).toHaveBeenCalledWith(
        t.tx,
        { q: undefined, societyId: undefined, statuses: undefined, blocked: true },
        [{ field: 'name', direction: 'asc' }],
        20,
        0,
      );
      expect(result.data).toMatchObject([
        { id: 'inst-1', blockedSections: ['staff'], activeStudents: 40, activeStaff: 5 },
      ]);
      expect(result.options.meta).toEqual({ page: 1, limit: 20, totalItems: 1, totalPages: 1 });
    });
  });

  describe('logos', () => {
    it('shows the logo of each listed Institution that has one, and asks only for those (INS-01)', async () => {
      const t = build();
      t.activeAmong.mockResolvedValueOnce([
        institution({ id: 'inst-1', logo_file_id: 'logo-1' }),
        institution({ id: 'inst-2', logo_file_id: null }),
      ]);
      const result = await t.service.options(owner);
      expect(t.logoUrls).toHaveBeenCalledWith(t.tx, ['inst-1']);
      expect(result.data).toMatchObject([
        { id: 'inst-1', logoUrl: 'https://cdn.test/inst-1.png' },
        { id: 'inst-2', logoUrl: null },
      ]);
    });

    it('asks for no logo when no Institution has one', async () => {
      const t = build();
      t.activeAmong.mockResolvedValueOnce([institution()]);
      expect((await t.service.options(owner)).data).toMatchObject([{ logoUrl: null }]);
      expect(t.logoUrls).not.toHaveBeenCalled();
    });

    it('shows a logo whose file is no longer Ready as none', async () => {
      const t = build(institution({ logo_file_id: 'logo-1' }));
      t.logoUrls.mockResolvedValueOnce(new Map());
      expect(await t.service.get(owner, 'inst-1')).toMatchObject({
        logoFileId: 'logo-1',
        logoUrl: null,
      });
    });

    it('shows the logo in INS-03, PLT-45 and PLT-19', async () => {
      const t = build(institution({ logo_file_id: 'logo-1' }));
      const url = 'https://cdn.test/inst-1.png';
      expect(await t.service.get(owner, 'inst-1')).toMatchObject({
        logoFileId: 'logo-1',
        logoUrl: url,
      });
      expect(await t.service.platformGet(caller(1), 'inst-1')).toMatchObject({ logoUrl: url });
      t.page.mockResolvedValueOnce({
        rows: [
          {
            ...institution({ logo_file_id: 'logo-1' }),
            staff_blocked: false,
            students_blocked: false,
          },
        ],
        total: 1,
      });
      const listed = await t.service.list(caller(1), {
        page: 1,
        limit: 20,
      } as Parameters<InstitutionService['list']>[1]);
      expect(listed.data).toMatchObject([{ logoUrl: url }]);
    });

    it('keeps the logo in the answer to a profile edit', async () => {
      const t = build(institution({ logo_file_id: 'logo-1' }));
      const result = await t.service.update(owner, 'inst-1', {
        version: 2,
        name: 'Green Valley School',
      } as UpdateInstitutionDto);
      expect(result.logoUrl).toBe('https://cdn.test/inst-1.png');
    });
  });

  describe('setLogo (INS-11)', () => {
    it('checks the file is a logo of this Institution, sets it, stamps the author and audits only the logo', async () => {
      const t = build();
      t.find
        .mockResolvedValueOnce(institution())
        .mockResolvedValueOnce(institution({ logo_file_id: 'logo-1', version: 3 }));
      const result = await t.service.setLogo(owner, 'inst-1', { logoFileId: 'logo-1' });
      expect(t.requireInstitution).toHaveBeenCalledWith(owner, 'inst-1');
      expect(t.transaction).toHaveBeenCalledWith(t.tenant, expect.any(Function));
      expect(t.find).toHaveBeenNthCalledWith(1, t.tx, 'inst-1', true);
      expect(t.requireLogo).toHaveBeenCalledWith(
        t.tx,
        'logo-1',
        { societyId: 'society-1', institutionId: 'inst-1' },
        'logoFileId',
      );
      expect(t.update).toHaveBeenCalledWith(t.tx, 'inst-1', {
        logo_file_id: 'logo-1',
        updated_by: 'person-1',
      });
      expect(t.record).toHaveBeenCalledWith(t.tx, {
        action: 'institution.update',
        institutionId: 'inst-1',
        societyId: 'society-1',
        entityType: 'institution',
        entityId: 'inst-1',
        before: { logo_file_id: null },
        after: { logo_file_id: 'logo-1' },
      });
      expect(result).toMatchObject({
        logoFileId: 'logo-1',
        logoUrl: 'https://cdn.test/inst-1.png',
        version: 3,
      });
    });

    it('takes the logo off with null, without checking a file', async () => {
      const t = build();
      t.find
        .mockResolvedValueOnce(institution({ logo_file_id: 'logo-1' }))
        .mockResolvedValueOnce(institution());
      const result = await t.service.setLogo(owner, 'inst-1', { logoFileId: null });
      expect(t.requireLogo).not.toHaveBeenCalled();
      expect(t.update).toHaveBeenCalledWith(t.tx, 'inst-1', {
        logo_file_id: null,
        updated_by: 'person-1',
      });
      expect(result).toMatchObject({ logoFileId: null, logoUrl: null });
    });

    it('writes nothing for the logo it already has', async () => {
      const t = build(institution({ logo_file_id: 'logo-1' }));
      const result = await t.service.setLogo(owner, 'inst-1', { logoFileId: 'logo-1' });
      expect(t.requireLogo).not.toHaveBeenCalled();
      expect(t.update).not.toHaveBeenCalled();
      expect(t.record).not.toHaveBeenCalled();
      expect(result.logoUrl).toBe('https://cdn.test/inst-1.png');
    });

    it('writes nothing when the file is refused', async () => {
      const t = build();
      t.requireLogo.mockRejectedValueOnce(AppException.notFound());
      expect((await refusal(t.service.setLogo(owner, 'inst-1', { logoFileId: 'x' }))).status).toBe(
        404,
      );
      expect(t.update).not.toHaveBeenCalled();
      expect(t.record).not.toHaveBeenCalled();
    });

    it('refuses a deactivated Institution, and one that is gone', async () => {
      expect(
        (
          await refusal(
            build(institution({ status: 0 })).service.setLogo(owner, 'inst-1', {
              logoFileId: null,
            }),
          )
        ).status,
      ).toBe(409);
      expect(
        (await refusal(build(null).service.setLogo(owner, 'inst-1', { logoFileId: null }))).status,
      ).toBe(404);
    });
  });
});
