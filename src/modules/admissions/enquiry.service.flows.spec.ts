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

describe('EnquiryService reads', () => {
  it('lists a page of the enquiries of the caller’s Institutions, newest first, and narrows to one Institution', async () => {
    const { service, enquiries, scopes } = build();
    const result = await service.list(principal, { page: 1, limit: 20 } as never);
    expect(result.data.map((e) => e.id)).toEqual(['enquiry-1']);
    expect(enquiries.page.mock.calls[0]![1]).toMatchObject({ institutionIds: [INSTITUTION] });
    expect(enquiries.page.mock.calls[0]![2]).toEqual([{ field: 'createdAt', direction: 'desc' }]);
    await service.list(principal, {
      page: 2,
      limit: 5,
      institutionId: INSTITUTION,
      sort: 'name',
      q: 'aar',
    } as never);
    expect(scopes.requireInstitution).toHaveBeenCalledWith(principal, INSTITUTION);
    expect(enquiries.page.mock.calls[1]!.slice(3)).toEqual([5, 5]);
  });

  it('refuses a caller with no Society', async () => {
    const { service, scopes } = build();
    scopes.forPrincipal.mockResolvedValue({ societyId: null } as unknown as RequestScope);
    await expect(service.list(principal, { page: 1, limit: 20 } as never)).rejects.toBeInstanceOf(
      AppException,
    );
    await expect(service.get(principal, 'enquiry-1')).rejects.toBeInstanceOf(AppException);
    await expect(service.update(principal, 'enquiry-1', { version: 1 })).rejects.toBeInstanceOf(
      AppException,
    );
    await expect(
      service.followUp(principal, 'enquiry-1', { version: 1, enquiryStatus: 2 }),
    ).rejects.toBeInstanceOf(AppException);
    await expect(service.deactivate(principal, 'enquiry-1')).rejects.toBeInstanceOf(AppException);
    await expect(service.studentDraft(principal, 'enquiry-1')).rejects.toBeInstanceOf(AppException);
  });

  it('gets one enquiry, and says 404 for one the caller cannot read', async () => {
    const { service } = build();
    expect(await service.get(principal, 'enquiry-1')).toMatchObject({ id: 'enquiry-1' });
    const none = build(null);
    await expect(none.service.get(principal, 'enquiry-1')).rejects.toBeInstanceOf(AppException);
  });
});

describe('EnquiryService changes', () => {
  it('records a follow-up with its audit entry, and writes nothing when nothing changed', async () => {
    const { service, enquiries, audit } = build();
    await service.followUp(principal, 'enquiry-1', {
      version: 1,
      enquiryStatus: 3,
      followUpDate: '2026-11-20',
    });
    expect(enquiries.update).toHaveBeenCalledWith(
      expect.anything(),
      'enquiry-1',
      expect.objectContaining({ enquiry_status: 3, follow_up_date: '2026-11-20' }),
    );
    expect(audit.record).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ action: 'admission_enquiry.follow_up', entityId: 'enquiry-1' }),
    );
    enquiries.update.mockClear();
    await service.followUp(principal, 'enquiry-1', { version: 1, enquiryStatus: 2 });
    expect(enquiries.update).not.toHaveBeenCalled();
  });

  it('refuses a stale version and a converted or missing enquiry', async () => {
    const { service } = build();
    await expect(
      service.followUp(principal, 'enquiry-1', { version: 9, enquiryStatus: 2 }),
    ).rejects.toMatchObject({ code: ErrorCode.VERSION_CONFLICT });
    const converted = build(row({ converted_student_id: 'student-1' }));
    await expect(
      converted.service.followUp(principal, 'enquiry-1', { version: 1, enquiryStatus: 3 }),
    ).rejects.toMatchObject({ code: ErrorCode.ENQUIRY_ALREADY_CONVERTED });
    const gone = build(row({ status: 0 }));
    await expect(gone.service.deactivate(principal, 'enquiry-1')).rejects.toBeInstanceOf(
      AppException,
    );
  });

  it('updates the fields that changed, and leaves an unchanged request alone', async () => {
    const { service, enquiries, audit } = build();
    await service.update(principal, 'enquiry-1', {
      version: 1,
      remarks: 'Call after 5',
      email: 'New@Example.com',
    });
    expect(enquiries.update).toHaveBeenCalledWith(
      expect.anything(),
      'enquiry-1',
      expect.objectContaining({ remarks: 'Call after 5', email: 'new@example.com' }),
    );
    expect(audit.record).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ action: 'admission_enquiry.updated' }),
    );
    enquiries.update.mockClear();
    await service.update(principal, 'enquiry-1', { version: 1, studentFirstName: 'Aarav' });
    expect(enquiries.update).not.toHaveBeenCalled();
  });

  it('deactivates an enquiry with its audit entry', async () => {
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
      expect.objectContaining({ action: 'admission_enquiry.deactivated' }),
    );
  });
});

describe('EnquiryService.studentDraft', () => {
  it('pre-fills the student with the father as the primary guardian and the mother second', async () => {
    const { service } = build(row({ enquiry_status: 5 }));
    const draft = await service.studentDraft(principal, 'enquiry-1');
    expect(draft).toMatchObject({
      fromEnquiryId: 'enquiry-1',
      firstName: 'Aarav',
      mobile: { countryCode: '91', number: '9876500100' },
      address: { line1: 'Kochi' },
      enrolment: {
        academicYearId: 'year-1',
        classId: 'class-1',
        sectionId: null,
        rollNumber: null,
      },
    });
    expect(draft.guardians).toEqual([
      expect.objectContaining({
        firstName: 'Ravi Menon',
        relation: 1,
        isPrimary: true,
        email: 'parent@example.com',
        phone: { countryCode: '91', number: '9876500101' },
      }),
      expect.objectContaining({
        firstName: 'Sita Menon',
        relation: 2,
        isPrimary: false,
        email: null,
        phone: null,
      }),
    ]);
  });

  it('has no address or guardians when the enquiry gives none, and is refused unless Admitted', async () => {
    const bare = build(
      row({ enquiry_status: 5, residential_address: null, father_name: null, mother_name: null }),
    );
    const draft = await bare.service.studentDraft(principal, 'enquiry-1');
    expect(draft.address).toBeNull();
    expect(draft.guardians).toEqual([]);
    const open = build(row({ enquiry_status: 3 }));
    await expect(open.service.studentDraft(principal, 'enquiry-1')).rejects.toMatchObject({
      code: ErrorCode.ENQUIRY_NOT_ADMITTED,
    });
    const converted = build(row({ enquiry_status: 5, converted_student_id: 'student-1' }));
    await expect(converted.service.studentDraft(principal, 'enquiry-1')).rejects.toMatchObject({
      code: ErrorCode.ENQUIRY_ALREADY_CONVERTED,
    });
  });
});
