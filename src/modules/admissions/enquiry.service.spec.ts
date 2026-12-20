import type { Principal } from '../../common/auth/access-token-verifier.js';
import { AppException } from '../../common/http/app-exception.js';
import { ErrorCode } from '../../common/http/error-codes.js';
import { FixedClock } from '../../common/time/clock.js';
import type { AuditService } from '../../platform/audit/index.js';
import type { DatabaseService, Tx } from '../../platform/database/index.js';
import type { GrantDirectory, PersonDirectory } from '../../platform/identity/index.js';
import type { NumberSequenceService } from '../../platform/numbering/index.js';
import type { RequestScope, ScopeService } from '../../platform/tenancy/index.js';
import type { EnquiryRepository, EnquiryRow, EnquiryView } from './enquiry.repository.js';
import { EnquiryService } from './enquiry.service.js';

const INSTITUTION = 'institution-1';
const principal = { personId: 'person-1' } as Principal;
const tenant = { societyId: 'society-1', institutionIds: [INSTITUTION], roleCode: 2 };

const row = (fields: Partial<EnquiryView> = {}): EnquiryView =>
  ({
    id: 'enquiry-1',
    created_at: new Date('2026-11-10T05:00:00.000Z'),
    updated_at: new Date('2026-11-10T05:00:00.000Z'),
    created_by: 'person-1',
    updated_by: 'person-1',
    version: 1,
    status: 1,
    society_id: 'society-1',
    institution_id: INSTITUTION,
    academic_year_id: 'year-1',
    enquiry_no: 'ENQ/2026-27/0001',
    student_first_name: 'Aarav',
    student_last_name: 'Menon',
    admission_for_class_id: 'class-1',
    class_name: '10th',
    student_country_code: '91',
    student_phone: '9876500100',
    email: 'parent@example.com',
    gender: 1,
    date_of_birth: '2014-03-09',
    father_name: 'Ravi Menon',
    mother_name: 'Sita Menon',
    father_phone: '9876500101',
    mother_phone: null,
    alternate_contact_number: null,
    father_occupation: null,
    mother_occupation: null,
    residential_address: 'Kochi',
    previous_school_name: null,
    enquiry_source: null,
    enquiry_source_detail: null,
    enquiry_status: 2,
    follow_up_date: '2026-11-17',
    remarks: null,
    assigned_staff_member_id: 'staff-1',
    staff_first_name: 'Anna',
    staff_last_name: 'Rao',
    converted_student_id: null,
    converted_at: null,
    ...fields,
  }) as unknown as EnquiryView;

function build(given: EnquiryView | null = row()) {
  const found = given ?? undefined;
  const database = {
    transaction: vi
      .fn<(tenant: unknown, work: (tx: Tx) => unknown) => unknown>()
      .mockImplementation((_tenant: unknown, work: (tx: Tx) => unknown) => work({} as Tx)),
  };
  const enquiries = {
    page: vi.fn<EnquiryRepository['page']>().mockResolvedValue({ rows: [row()], total: 7 }),
    find: vi.fn<EnquiryRepository['find']>().mockResolvedValue(found as EnquiryRow | undefined),
    get: vi.fn<EnquiryRepository['get']>().mockResolvedValue(found),
    update: vi
      .fn<EnquiryRepository['update']>()
      .mockImplementation((_tx, _id, changes) =>
        Promise.resolve({ ...(found as EnquiryRow), ...changes } as EnquiryRow),
      ),
  };
  const scopes = {
    forPrincipal: vi
      .fn<ScopeService['forPrincipal']>()
      .mockResolvedValue({ societyId: 'society-1', tenant } as unknown as RequestScope),
    requireInstitution: vi
      .fn<ScopeService['requireInstitution']>()
      .mockResolvedValue({ institutionId: INSTITUTION, societyId: 'society-1', tenant }),
  };
  const people = { describe: vi.fn<PersonDirectory['describe']>().mockResolvedValue(new Map()) };
  const audit = { record: vi.fn<AuditService['record']>().mockResolvedValue('audit-1') };
  const service = new EnquiryService(
    database as unknown as DatabaseService,
    enquiries as unknown as EnquiryRepository,
    scopes as unknown as ScopeService,
    people as unknown as PersonDirectory,
    {} as GrantDirectory,
    {} as NumberSequenceService,
    audit as unknown as AuditService,
    new FixedClock(new Date('2026-11-17T05:00:00.000Z')),
  );
  return { service, enquiries, scopes, audit };
}

describe('EnquiryService.overview', () => {
  it('counts the open enquiries, and lists the ones due today or earlier and the latest made', async () => {
    const { service, enquiries } = build();
    enquiries.page
      .mockResolvedValueOnce({ rows: [], total: 5 })
      .mockResolvedValueOnce({ rows: [row()], total: 1 })
      .mockResolvedValueOnce({ rows: [row({ id: 'enquiry-2' })], total: 9 });
    const overview = await service.overview(principal, INSTITUTION);
    expect(overview.pendingCount).toBe(5);
    expect(overview.actionRequired).toEqual([
      expect.objectContaining({
        id: 'enquiry-1',
        studentName: 'Aarav Menon',
        className: '10th',
        followUpDate: '2026-11-17',
        assignedStaff: { id: 'staff-1', name: 'Anna Rao' },
      }),
    ]);
    expect(overview.recent.map((card) => card.id)).toEqual(['enquiry-2']);
    expect(enquiries.page.mock.calls[0]!.slice(1)).toEqual([
      { institutionIds: [INSTITUTION], statuses: [1, 2, 3, 4] },
      [],
      1,
      0,
    ]);
    expect(enquiries.page.mock.calls[1]![1]).toMatchObject({ followUpBy: '2026-11-17' });
    expect(enquiries.page.mock.calls[2]![2]).toEqual([{ field: 'createdAt', direction: 'desc' }]);
  });

  it('leaves out the staff member of an enquiry assigned to none', async () => {
    const { service, enquiries } = build();
    enquiries.page.mockResolvedValue({
      rows: [row({ assigned_staff_member_id: null, student_last_name: null })],
      total: 1,
    });
    const overview = await service.overview(principal, INSTITUTION);
    expect(overview.recent[0]).toMatchObject({ assignedStaff: null, studentName: 'Aarav' });
  });
});

describe('EnquiryService.list', () => {
  it('pages the enquiries of the Institutions the caller reaches, newest first', async () => {
    const { service, enquiries, scopes } = build();
    scopes.forPrincipal.mockResolvedValue({
      societyId: 'society-1',
      tenant,
    } as unknown as RequestScope);
    const result = await service.list(principal, { page: 2, limit: 5 } as never);
    expect(result.data).toEqual([expect.objectContaining({ enquiryNo: 'ENQ/2026-27/0001' })]);
    expect(result.options.meta).toMatchObject({ page: 2, limit: 5, totalItems: 7, totalPages: 2 });
    expect(enquiries.page.mock.calls[0]![1]).toMatchObject({ institutionIds: [INSTITUTION] });
    expect(enquiries.page.mock.calls[0]![4]).toBe(5);
  });

  it('narrows to one Institution, and refuses a caller with no Society', async () => {
    const { service, enquiries, scopes } = build();
    await service.list(principal, { institutionId: INSTITUTION, page: 1, limit: 20 } as never);
    expect(scopes.requireInstitution).toHaveBeenCalledWith(principal, INSTITUTION);
    expect(enquiries.page.mock.calls[0]![1]).toMatchObject({ institutionIds: [INSTITUTION] });
    scopes.forPrincipal.mockResolvedValue({ societyId: null } as unknown as RequestScope);
    await expect(service.list(principal, { page: 1, limit: 20 } as never)).rejects.toBeInstanceOf(
      AppException,
    );
  });
});

describe('EnquiryService.get', () => {
  it('reads one enquiry, and is 404 for one that is hidden', async () => {
    const { service, enquiries } = build();
    expect(await service.get(principal, 'enquiry-1')).toMatchObject({
      id: 'enquiry-1',
      canConvert: false,
      class: { id: 'class-1', name: '10th' },
    });
    enquiries.get.mockResolvedValue(undefined);
    await expect(service.get(principal, 'enquiry-1')).rejects.toMatchObject({ status: 404 });
  });
});

describe('EnquiryService.deactivate', () => {
  it('sets the enquiry aside and audits it', async () => {
    const { service, enquiries, audit } = build();
    expect(await service.deactivate(principal, 'enquiry-1')).toEqual({
      id: 'enquiry-1',
      status: 0,
    });
    expect(enquiries.update).toHaveBeenCalledWith(
      expect.anything(),
      'enquiry-1',
      expect.objectContaining({ status: 0 }),
    );
    expect(audit.record).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ action: 'admission_enquiry.deactivated', entityId: 'enquiry-1' }),
    );
  });

  it('refuses an enquiry that became a student, one already deactivated and one that is not there', async () => {
    const converted = build(row({ converted_student_id: 'student-1', enquiry_status: 5 }));
    await expect(converted.service.deactivate(principal, 'enquiry-1')).rejects.toMatchObject({
      status: 409,
      code: ErrorCode.ENQUIRY_ALREADY_CONVERTED,
    });
    const gone = build(row({ status: 0 }));
    await expect(gone.service.deactivate(principal, 'enquiry-1')).rejects.toMatchObject({
      status: 404,
    });
    const missing = build(null);
    await expect(missing.service.deactivate(principal, 'enquiry-1')).rejects.toBeInstanceOf(
      AppException,
    );
  });
});

describe('EnquiryService.studentDraft', () => {
  it('fills the Add Student form from an Admitted enquiry', async () => {
    const { service } = build(row({ enquiry_status: 5 }));
    const draft = await service.studentDraft(principal, 'enquiry-1');
    expect(draft).toMatchObject({
      fromEnquiryId: 'enquiry-1',
      firstName: 'Aarav',
      lastName: 'Menon',
      mobile: { countryCode: '91', number: '9876500100' },
      contactEmail: 'parent@example.com',
    });
    expect(draft.guardians[0]).toMatchObject({ firstName: 'Ravi Menon', isPrimary: true });
  });

  it('is refused unless the enquiry is Admitted and not yet a student', async () => {
    const open = build(row({ enquiry_status: 2 }));
    await expect(open.service.studentDraft(principal, 'enquiry-1')).rejects.toMatchObject({
      status: 422,
      code: ErrorCode.ENQUIRY_NOT_ADMITTED,
    });
    const converted = build(row({ enquiry_status: 5, converted_student_id: 'student-1' }));
    await expect(converted.service.studentDraft(principal, 'enquiry-1')).rejects.toMatchObject({
      status: 409,
    });
  });
});

describe('EnquiryService.split', () => {
  it('counts the new, the visited and the open follow-ups due today or earlier', async () => {
    const { service, enquiries, scopes } = build();
    enquiries.page
      .mockResolvedValueOnce({ rows: [], total: 4 })
      .mockResolvedValueOnce({ rows: [], total: 2 })
      .mockResolvedValueOnce({ rows: [], total: 3 });
    expect(await service.split(principal, INSTITUTION)).toEqual({
      newEnquiries: 4,
      visited: 2,
      followUpsDue: 3,
    });
    expect(scopes.requireInstitution).toHaveBeenCalledWith(principal, INSTITUTION);
    expect(enquiries.page.mock.calls.map((call) => call[1])).toEqual([
      { institutionIds: [INSTITUTION], statuses: [1] },
      { institutionIds: [INSTITUTION], statuses: [3] },
      { institutionIds: [INSTITUTION], statuses: [1, 2, 3, 4], followUpBy: '2026-11-17' },
    ]);
    for (const call of enquiries.page.mock.calls) expect(call.slice(2)).toEqual([[], 1, 0]);
  });

  it('reads nothing for an Institution the caller does not reach', async () => {
    const { service, enquiries, scopes } = build();
    scopes.requireInstitution.mockRejectedValue(AppException.notFound());
    await expect(service.split(principal, INSTITUTION)).rejects.toMatchObject({
      code: ErrorCode.NOT_FOUND,
    });
    expect(enquiries.page).not.toHaveBeenCalled();
  });
});
