import { AppException } from '../../common/http/app-exception.js';
import type { Principal } from '../../common/auth/access-token-verifier.js';
import type { DatabaseService, TenantContext, Tx } from '../../platform/database/index.js';
import type { PersonDirectory } from '../../platform/identity/index.js';
import type { InstitutionContext, ScopeService } from '../../platform/tenancy/index.js';
import type {
  AcademicYearDirectory,
  SectionDirectory,
  StaffDirectory,
  SubjectDirectory,
} from '../academic-setup/index.js';
import type { MarksSheetListRow, MarksSheetRepository } from './marks-sheet.repository.js';
import { MarksSheetAccess } from './marks-sheet.access.js';
import { MarksSheetListService } from './marks-sheet-list.service.js';

const admin = { personId: 'person-1', roleCode: 3, societyId: 'society-1' } as Principal;
const tenant = {
  personId: 'person-1',
  roleCode: 3,
  societyId: 'society-1',
  institutionIds: ['inst-1'],
} as TenantContext;
const context: InstitutionContext = { institutionId: 'inst-1', societyId: 'society-1', tenant };
const at = new Date('2026-08-12T05:00:00.000Z');
const row = {
  id: 'sheet-1',
  version: 3,
  institution_id: 'inst-1',
  exam_paper_id: 'paper-1',
  sheet_status: 2,
  entered_by_staff_member_id: 'staff-1',
  submitted_at: at,
  submitted_by: 'person-1',
  exam_id: 'exam-1',
  exam_name: 'Unit Test 1',
  subject_id: 'subject-1',
  section_id: 'section-1',
  exam_date: '2026-08-10',
  max_marks: 100,
  passing_marks: 35,
  line_count: '30',
  absent_count: '2',
} as MarksSheetListRow;

function build() {
  const tx = {} as Tx;
  const list = vi.fn<MarksSheetRepository['list']>().mockResolvedValue([row]);
  const yearToRead = vi.fn<AcademicYearDirectory['yearToRead']>().mockResolvedValue('year-1');
  const requireInstitution = vi.fn<ScopeService['requireInstitution']>().mockResolvedValue(context);
  const forPrincipal = vi
    .fn<ScopeService['forPrincipal']>()
    .mockResolvedValue({ tenant } as Awaited<ReturnType<ScopeService['forPrincipal']>>);
  const find = vi.fn<MarksSheetRepository['find']>().mockResolvedValue(row);
  const summaryOf = vi.fn<MarksSheetRepository['summaryOf']>().mockResolvedValue(row);
  const database = {
    transaction: (_tenant: TenantContext, work: (tx: Tx) => unknown) => work(tx),
  } as unknown as DatabaseService;
  const service = new MarksSheetListService(
    database,
    { list, find, summaryOf } as unknown as MarksSheetRepository,
    { requireInstitution, forPrincipal } as unknown as ScopeService,
    new MarksSheetAccess(
      database,
      { find } as unknown as MarksSheetRepository,
      { requireInstitution, forPrincipal } as unknown as ScopeService,
    ),
    { yearToRead } as unknown as AcademicYearDirectory,
    {
      names: vi
        .fn<SubjectDirectory['names']>()
        .mockResolvedValue(new Map([['subject-1', 'Mathematics']])),
    } as unknown as SubjectDirectory,
    {
      names: vi
        .fn<SectionDirectory['names']>()
        .mockResolvedValue(
          new Map([['section-1', { displayName: 'A', classId: 'class-1', className: '10th' }]]),
        ),
    } as unknown as SectionDirectory,
    {
      names: vi.fn<StaffDirectory['names']>().mockResolvedValue(new Map([['staff-1', 'Asha Rao']])),
    } as unknown as StaffDirectory,
    {
      describe: vi
        .fn<PersonDirectory['describe']>()
        .mockResolvedValue(
          new Map([['person-1', { id: 'person-1', displayName: 'Asha Rao', roleName: 'Teacher' }]]),
        ),
    } as unknown as PersonDirectory,
  );
  return { service, list, find, summaryOf, yearToRead, requireInstitution, forPrincipal };
}

describe('MarksSheetListService.list', () => {
  it('lists the Submitted sheets of the current year by default, shown with their paper and counts', async () => {
    const t = build();
    const result = await t.service.list(admin, { institutionId: 'inst-1' });
    expect(t.requireInstitution).toHaveBeenCalledWith(admin, 'inst-1');
    expect(t.yearToRead).toHaveBeenCalledWith(expect.anything(), 'inst-1', undefined);
    expect(t.list).toHaveBeenCalledWith(expect.anything(), {
      academicYearId: 'year-1',
      sheetStatus: 2,
      examId: undefined,
    });
    expect(result.data).toEqual([
      {
        id: 'sheet-1',
        version: 3,
        institutionId: 'inst-1',
        sheetStatus: 2,
        exam: { id: 'exam-1', name: 'Unit Test 1' },
        paper: {
          id: 'paper-1',
          subject: { id: 'subject-1', name: 'Mathematics' },
          sectionId: 'section-1',
          sectionName: 'A',
          className: '10th',
          examDate: '2026-08-10',
          maxMarks: 100,
          passingMarks: 35,
        },
        enteredBy: { id: 'staff-1', displayName: 'Asha Rao' },
        submittedAt: at.toISOString(),
        submittedBy: { id: 'person-1', displayName: 'Asha Rao', roleName: 'Teacher' },
        studentCount: 30,
        absentCount: 2,
      },
    ]);
  });

  it('passes on the state, the exam and the year it was asked for', async () => {
    const t = build();
    await t.service.list(admin, {
      institutionId: 'inst-1',
      academicYearId: 'year-9',
      status: 3,
      examId: 'exam-1',
    });
    expect(t.yearToRead).toHaveBeenCalledWith(expect.anything(), 'inst-1', 'year-9');
    expect(t.list).toHaveBeenCalledWith(expect.anything(), {
      academicYearId: 'year-1',
      sheetStatus: 3,
      examId: 'exam-1',
    });
  });
});

describe('MarksSheetListService.one', () => {
  it('shows one sheet of any state as a list shows it, after checking its Institution is in reach', async () => {
    const t = build();
    t.summaryOf.mockResolvedValue({ ...row, sheet_status: 3 });
    const sheet = await t.service.one(admin, 'sheet-1');
    expect(t.requireInstitution).toHaveBeenCalledWith(admin, 'inst-1');
    expect(t.summaryOf).toHaveBeenCalledWith(expect.anything(), 'sheet-1');
    expect(sheet).toMatchObject({
      id: 'sheet-1',
      sheetStatus: 3,
      paper: { id: 'paper-1', subject: { name: 'Mathematics' } },
      exam: { name: 'Unit Test 1' },
    });
  });

  it('is 404 for a sheet that does not exist, and reads no Institution then', async () => {
    const t = build();
    t.find.mockResolvedValue(undefined);
    await expect(t.service.one(admin, 'sheet-1')).rejects.toBeInstanceOf(AppException);
    expect(t.requireInstitution).not.toHaveBeenCalled();
  });

  it('is 404 for a sheet whose Institution is out of reach', async () => {
    const t = build();
    t.requireInstitution.mockRejectedValue(AppException.notFound());
    await expect(t.service.one(admin, 'sheet-1')).rejects.toBeInstanceOf(AppException);
    expect(t.summaryOf).not.toHaveBeenCalled();
  });

  it('is 404 for a sheet whose paper or exam was removed', async () => {
    const t = build();
    t.summaryOf.mockResolvedValue(undefined);
    await expect(t.service.one(admin, 'sheet-1')).rejects.toBeInstanceOf(AppException);
  });
});
