import type { Principal } from '../../common/auth/access-token-verifier.js';
import type { Clock } from '../../common/time/clock.js';
import type { DatabaseService, TenantContext, Tx } from '../../platform/database/index.js';
import type {
  InstitutionDirectory,
  InstitutionName,
  RequestScope,
  ScopeService,
} from '../../platform/tenancy/index.js';
import { OwnerPriceRateService } from './owner-price-rate.service.js';
import type { PriceRateRepository, PriceRateRow } from './price-rate.repository.js';

const owner = { personId: 'owner-1', roleCode: 2, societyId: 'society-1' } as unknown as Principal;
const tx = {} as Tx;
const tenant = { societyId: 'society-1', roleCode: 2 } as TenantContext;

const named = (id: string, name: string): [string, InstitutionName] => [
  id,
  { id, name, societyId: 'society-1', societyName: 'Sunrise Trust' },
];

const rate = (overrides: Partial<PriceRateRow>): PriceRateRow =>
  ({
    id: 'rate-1',
    society_id: 'society-1',
    institution_id: 'inst-1',
    rate_per_student_amount: '50.00',
    effective_from_date: '2026-04-01',
    note: 'Internal note for BravyNix',
    created_by: 'admin-1',
    created_at: new Date('2026-03-01T00:00:00Z'),
    ...overrides,
  }) as PriceRateRow;

function build(institutionIds: string[], names: Map<string, InstitutionName>) {
  const tenants: TenantContext[] = [];
  const transaction = vi.fn<DatabaseService['transaction']>((context, work) => {
    tenants.push(context);
    return work(tx);
  });
  const ofInstitutions = vi.fn<PriceRateRepository['ofInstitutions']>().mockResolvedValue([]);
  const namesOf = vi.fn<InstitutionDirectory['names']>().mockResolvedValue(names);
  const scope = {
    tenant,
    institutions: institutionIds.map((id) => ({ id, staffBlocked: false })),
  } as unknown as RequestScope;
  const forPrincipal = vi.fn<ScopeService['forPrincipal']>().mockResolvedValue(scope);
  const service = new OwnerPriceRateService(
    { transaction } as unknown as DatabaseService,
    { ofInstitutions } as unknown as PriceRateRepository,
    { names: namesOf } as unknown as InstitutionDirectory,
    { forPrincipal } as unknown as ScopeService,
    { todayIst: () => '2026-12-23' } as Clock,
  );
  return { service, tenants, ofInstitutions, namesOf, forPrincipal };
}

describe('OwnerPriceRateService list (BIL-03)', () => {
  it('reads the rates of the Owner’s Institutions in the Owner’s own tenant', async () => {
    const { service, tenants, ofInstitutions, namesOf, forPrincipal } = build(
      ['inst-1', 'inst-2'],
      new Map([named('inst-1', 'Green Valley'), named('inst-2', 'Blue Hills')]),
    );
    await service.list(owner);
    expect(forPrincipal).toHaveBeenCalledWith(owner);
    expect(tenants).toEqual([tenant]);
    expect(ofInstitutions).toHaveBeenCalledWith(tx, ['inst-1', 'inst-2']);
    expect(namesOf).toHaveBeenCalledWith(tx, ['inst-1', 'inst-2']);
  });

  it('gives each Institution, by name, the rate in force today and the scheduled ones, soonest first', async () => {
    const { service, ofInstitutions } = build(
      ['inst-1', 'inst-2'],
      new Map([named('inst-1', 'Green Valley'), named('inst-2', 'Blue Hills')]),
    );
    ofInstitutions.mockResolvedValue([
      rate({ id: 'a', effective_from_date: '2026-04-01', rate_per_student_amount: '40.00' }),
      rate({ id: 'b', effective_from_date: '2027-06-01', rate_per_student_amount: '60.00' }),
      rate({ id: 'c', effective_from_date: '2026-10-01', rate_per_student_amount: '50.00' }),
      rate({ id: 'd', effective_from_date: '2027-03-23', rate_per_student_amount: '55.00' }),
      rate({
        id: 'e',
        institution_id: 'inst-2',
        effective_from_date: '2027-03-23',
        rate_per_student_amount: '100.00',
      }),
    ]);
    const result = await service.list(owner);
    expect(result.options.meta).toBeNull();
    expect(result.data).toEqual([
      {
        institution: { id: 'inst-2', name: 'Blue Hills' },
        rateInForce: null,
        upcomingRates: [{ ratePerStudentAmount: '100.00', effectiveFromDate: '2027-03-23' }],
      },
      {
        institution: { id: 'inst-1', name: 'Green Valley' },
        rateInForce: { ratePerStudentAmount: '50.00', effectiveFromDate: '2026-10-01' },
        upcomingRates: [
          { ratePerStudentAmount: '55.00', effectiveFromDate: '2027-03-23' },
          { ratePerStudentAmount: '60.00', effectiveFromDate: '2027-06-01' },
        ],
      },
    ]);
  });

  it('lists an Institution with no rate yet, and shows no note, author or rate ID', async () => {
    const { service } = build(['inst-1'], new Map([named('inst-1', 'Green Valley')]));
    const result = await service.list(owner);
    expect(result.data).toEqual([
      { institution: { id: 'inst-1', name: 'Green Valley' }, rateInForce: null, upcomingRates: [] },
    ]);
  });

  it('answers an empty list for a Society with no active Institution', async () => {
    const { service } = build([], new Map());
    expect((await service.list(owner)).data).toEqual([]);
  });
});
