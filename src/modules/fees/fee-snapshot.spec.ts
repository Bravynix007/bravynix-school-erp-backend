import type { Principal } from '../../common/auth/access-token-verifier.js';
import { AppException } from '../../common/http/app-exception.js';
import { ErrorCode } from '../../common/http/error-codes.js';
import type { DatabaseService, Tx } from '../../platform/database/index.js';
import type { ScopeService } from '../../platform/tenancy/index.js';
import type { AcademicYearDirectory } from '../academic-setup/index.js';
import type { FeeAccountRepository } from './fee-account.repository.js';
import { FeeSnapshot } from './fee-snapshot.js';

const principal = {} as Principal;

function build(yearId: string | null = 'year-1') {
  const database = {
    transaction: vi
      .fn<(tenant: unknown, work: (tx: Tx) => unknown) => unknown>()
      .mockImplementation((_tenant: unknown, work: (tx: Tx) => unknown) => work({} as Tx)),
  };
  const accounts = {
    yearTotals: vi
      .fn<FeeAccountRepository['yearTotals']>()
      .mockResolvedValue({ total: '2000.00', paid: '500.00', pending: '1500.00' }),
  };
  const scope = {
    requireInstitution: vi
      .fn<ScopeService['requireInstitution']>()
      .mockResolvedValue({ institutionId: 'i', societyId: 's', tenant: {} }),
  };
  const years = {
    currentId: vi.fn<AcademicYearDirectory['currentId']>().mockResolvedValue(yearId),
  };
  const snapshot = new FeeSnapshot(
    database as unknown as DatabaseService,
    accounts as unknown as FeeAccountRepository,
    scope as unknown as ScopeService,
    years as unknown as AcademicYearDirectory,
  );
  return { snapshot, accounts, scope };
}

describe('FeeSnapshot.ofInstitution', () => {
  it('sums the open accounts of the current year', async () => {
    const { snapshot, accounts } = build();
    expect(await snapshot.ofInstitution(principal, 'i')).toEqual({
      total: '2000.00',
      collected: '500.00',
      pending: '1500.00',
      collectedPercent: 25,
    });
    expect(accounts.yearTotals).toHaveBeenCalledWith(expect.anything(), 'i', 'year-1');
  });

  it('has no card while the Institution has no current year', async () => {
    const { snapshot, accounts } = build(null);
    expect(await snapshot.ofInstitution(principal, 'i')).toBeNull();
    expect(accounts.yearTotals).not.toHaveBeenCalled();
  });

  it('reads nothing for an Institution the caller does not reach', async () => {
    const { snapshot, scope, accounts } = build();
    scope.requireInstitution.mockRejectedValue(AppException.notFound());
    await expect(snapshot.ofInstitution(principal, 'i')).rejects.toMatchObject({
      code: ErrorCode.NOT_FOUND,
    });
    expect(accounts.yearTotals).not.toHaveBeenCalled();
  });
});
