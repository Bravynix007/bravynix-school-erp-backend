import type { Principal } from '../../common/auth/access-token-verifier.js';
import { RoleCode } from '../../common/auth/roles.js';
import { AppException } from '../../common/http/app-exception.js';
import { FixedClock } from '../../common/time/clock.js';
import type { AuditService } from '../../platform/audit/index.js';
import type { DatabaseService, Tx } from '../../platform/database/index.js';
import type { FileDirectory } from '../../platform/files/index.js';
import type { PersonDirectory } from '../../platform/identity/index.js';
import type { RequestScope, ScopeService } from '../../platform/tenancy/index.js';
import type { AdBannerRepository, AdBannerRow } from './ad-banner.repository.js';
import { AdBannerService } from './ad-banner.service.js';

const INSTITUTION = 'institution-1';
const tenant = { societyId: 'society-1', institutionIds: [INSTITUTION], roleCode: 2 };
const principal = (roleCode: Principal['roleCode']) =>
  ({ personId: 'person-1', roleCode }) as Principal;

const banner = (fields: Partial<AdBannerRow> = {}): AdBannerRow =>
  ({
    id: 'banner-1',
    title: 'Admissions open',
    image_file_id: 'file-1',
    source_image_url: null,
    link_url: 'https://school.example/admissions',
    start_date: '2026-11-01',
    end_date: '2026-12-31',
    audience: 1,
    display_order: 0,
    scope: 2,
    institution_id: INSTITUTION,
    status: 1,
    version: 1,
    created_at: new Date('2026-10-30T05:00:00.000Z'),
    updated_at: new Date('2026-10-30T05:00:00.000Z'),
    created_by: 'person-1',
    updated_by: 'person-1',
    ...fields,
  }) as AdBannerRow;

function build(rows: AdBannerRow[], urls: [string, string][] = [['file-1', 'https://cdn/1.jpg']]) {
  const database = {
    transaction: vi
      .fn<(tenant: unknown, work: (tx: Tx) => unknown) => unknown>()
      .mockImplementation((_tenant: unknown, work: (tx: Tx) => unknown) => work({} as Tx)),
  };
  const banners = { list: vi.fn<AdBannerRepository['list']>().mockResolvedValue(rows) };
  const scopes = {
    forPrincipal: vi
      .fn<ScopeService['forPrincipal']>()
      .mockResolvedValue({ societyId: 'society-1', tenant } as unknown as RequestScope),
    requireInstitution: vi
      .fn<ScopeService['requireInstitution']>()
      .mockResolvedValue({ institutionId: INSTITUTION, societyId: 'society-1', tenant }),
  };
  const people = { describe: vi.fn<PersonDirectory['describe']>().mockResolvedValue(new Map()) };
  const files = {
    publicUrls: vi.fn<FileDirectory['publicUrls']>().mockResolvedValue(new Map(urls)),
  };
  const service = new AdBannerService(
    database as unknown as DatabaseService,
    banners as unknown as AdBannerRepository,
    scopes as unknown as ScopeService,
    people as unknown as PersonDirectory,
    {} as AuditService,
    files as unknown as FileDirectory,
    new FixedClock(new Date('2026-11-17T05:00:00.000Z')),
  );
  return { service, banners, scopes, files };
}

const context = { institutionId: INSTITUTION, societyId: 'society-1', tenant };

describe('AdBannerService.carousel', () => {
  it('shows the banners inside their dates for the audience of the role, with the picture and the link', async () => {
    const { service, banners } = build([
      banner(),
      banner({ id: 'staff', audience: 3 }),
      banner({ id: 'parents', audience: 2 }),
      banner({ id: 'over', end_date: '2026-11-16' }),
      banner({ id: 'not-yet', start_date: '2026-11-18' }),
    ]);
    const forParent = await service.carousel(principal(RoleCode.StudentParent), context);
    expect(forParent.map((b) => b.id)).toEqual(['banner-1', 'parents']);
    expect(forParent[0]).toEqual({
      id: 'banner-1',
      title: 'Admissions open',
      image: { id: 'file-1', url: 'https://cdn/1.jpg' },
      linkUrl: 'https://school.example/admissions',
    });
    expect(banners.list).toHaveBeenCalledWith(expect.anything(), INSTITUTION);
    const forTeacher = await service.carousel(principal(RoleCode.TeacherStaff), context);
    expect(forTeacher.map((b) => b.id)).toEqual(['banner-1', 'staff']);
  });

  it('leaves out a banner whose picture is gone, and shows at most 10', async () => {
    const gone = build([banner()], []);
    expect(await gone.service.carousel(principal(RoleCode.SocietyOwner), context)).toEqual([]);
    const many = build(Array.from({ length: 14 }, (_, i) => banner({ id: `b${i}` })));
    expect(await many.service.carousel(principal(RoleCode.SocietyOwner), context)).toHaveLength(10);
  });

  it('counts the ten after leaving out the banners whose picture is gone', async () => {
    const rows = Array.from({ length: 13 }, (_, i) =>
      banner({ id: `b${i}`, image_file_id: `file-${i}` }),
    );
    // The first three have no picture any more; ten with one remain.
    const urls = rows
      .slice(3)
      .map((row): [string, string] => [row.image_file_id, `https://cdn/${row.id}.jpg`]);
    const { service } = build(rows, urls);
    const shown = await service.carousel(principal(RoleCode.SocietyOwner), context);
    expect(shown.map((b) => b.id)).toEqual(rows.slice(3).map((row) => row.id));
  });
});

describe('AdBannerService.list', () => {
  it('lists the active banners of the Society for the Owner, with what the Owner may do', async () => {
    const { service, banners, scopes } = build([
      banner(),
      banner({ id: 'b2', scope: 1, institution_id: null }),
    ]);
    const result = await service.list(principal(RoleCode.SocietyOwner), {});
    expect(result.data.map((b) => [b.id, b.isLive, b.canEdit])).toEqual([
      ['banner-1', true, true],
      ['b2', true, true],
    ]);
    expect(banners.list).toHaveBeenCalledWith(expect.anything(), undefined);
    const admin = await service.list(principal(RoleCode.InstitutionAdmin), {
      institutionId: INSTITUTION,
    });
    expect(scopes.requireInstitution).toHaveBeenCalledWith(expect.anything(), INSTITUTION);
    expect(admin.data).toHaveLength(2);
  });

  it('refuses a caller with no Society', async () => {
    const { service, scopes } = build([]);
    scopes.forPrincipal.mockResolvedValue({ societyId: null } as unknown as RequestScope);
    await expect(service.list(principal(RoleCode.SuperAdmin), {})).rejects.toBeInstanceOf(
      AppException,
    );
  });
});
