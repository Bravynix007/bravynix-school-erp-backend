import type { Principal } from '../../common/auth/access-token-verifier.js';
import { AppException } from '../../common/http/app-exception.js';
import type { DatabaseService, TenantContext, Tx } from '../../platform/database/index.js';
import type { InstitutionContext, ScopeService } from '../../platform/tenancy/index.js';
import { MarksSheetAccess } from './marks-sheet.access.js';
import type { MarksSheetRepository, MarksSheetRow } from './marks-sheet.repository.js';

const principal = { personId: 'person-1', roleCode: 3, societyId: 'society-1' } as Principal;
const tenant = { institutionIds: ['inst-1'] } as TenantContext;
const context: InstitutionContext = { institutionId: 'inst-1', societyId: 'society-1', tenant };

function build(options: { missing?: boolean } = {}) {
  const find = vi
    .fn<MarksSheetRepository['find']>()
    .mockResolvedValue(
      options.missing ? undefined : ({ institution_id: 'inst-1' } as MarksSheetRow),
    );
  const forPrincipal = vi
    .fn<ScopeService['forPrincipal']>()
    .mockResolvedValue({ tenant } as Awaited<ReturnType<ScopeService['forPrincipal']>>);
  const requireInstitution = vi.fn<ScopeService['requireInstitution']>().mockResolvedValue(context);
  const access = new MarksSheetAccess(
    {
      transaction: (_tenant: TenantContext, work: (tx: Tx) => unknown) => work({} as Tx),
    } as unknown as DatabaseService,
    { find } as unknown as MarksSheetRepository,
    { forPrincipal, requireInstitution } as unknown as ScopeService,
  );
  return { access, find, requireInstitution };
}

describe('MarksSheetAccess.contextOf', () => {
  it('is the Institution of the sheet, which the caller must reach', async () => {
    const t = build();
    expect(await t.access.contextOf(principal, 'sheet-1')).toBe(context);
    expect(t.find).toHaveBeenCalledWith(expect.anything(), 'sheet-1');
    expect(t.requireInstitution).toHaveBeenCalledWith(principal, 'inst-1');
  });

  it('is 404 for a sheet that is not there, asking nothing of the Institution', async () => {
    const t = build({ missing: true });
    await expect(t.access.contextOf(principal, 'sheet-1')).rejects.toBeInstanceOf(AppException);
    expect(t.requireInstitution).not.toHaveBeenCalled();
  });

  it('passes on the 404 for an Institution out of reach', async () => {
    const t = build();
    t.requireInstitution.mockRejectedValue(AppException.notFound());
    await expect(t.access.contextOf(principal, 'sheet-1')).rejects.toMatchObject({ status: 404 });
  });
});
