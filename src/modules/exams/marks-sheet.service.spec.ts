import type { Principal } from '../../common/auth/access-token-verifier.js';
import { AppException } from '../../common/http/app-exception.js';
import type { AuditService } from '../../platform/audit/index.js';
import type { DatabaseService, TenantContext, Tx } from '../../platform/database/index.js';
import type { PersonDirectory } from '../../platform/identity/index.js';
import type { InstitutionContext, ScopeService } from '../../platform/tenancy/index.js';
import type { StaffDirectory } from '../academic-setup/index.js';
import type { ExamPaperRepository, ExamPaperRow } from './exam-paper.repository.js';
import type { ExamPaperService } from './exam-paper.service.js';
import type { ExamPeople, ExamStudent } from './exam-people.js';
import type { Clock } from '../../common/time/clock.js';
import type { ExamRepository, ExamRow } from './exam.repository.js';
import type { SaveMarksSheetDto, SaveStudentMarksDto } from './marks-sheet.dto.js';
import type {
  MarksLineRow,
  MarksSheetRepository,
  MarksSheetRow,
} from './marks-sheet.repository.js';
import { MarksSheetAccess } from './marks-sheet.access.js';
import type { MarksSheetNotifier } from './marks-sheet.notifier.js';
import type { ResultPublicationRepository } from './result-publication.repository.js';
import { MarksSheetService } from './marks-sheet.service.js';

const principal = (roleCode: number) =>
  ({ personId: 'person-1', roleCode, societyId: 'society-1' }) as Principal;
const admin = principal(3);
const teacher = principal(4);

const tenant = {
  personId: 'person-1',
  roleCode: 3,
  societyId: 'society-1',
  institutionIds: ['inst-1'],
} as TenantContext;
const context: InstitutionContext = { institutionId: 'inst-1', societyId: 'society-1', tenant };

const at = new Date('2026-08-10T06:00:00.000Z');
const paper = (overrides: Partial<ExamPaperRow> = {}) =>
  ({
    id: 'paper-1',
    status: 1,
    society_id: 'society-1',
    institution_id: 'inst-1',
    academic_year_id: 'year-1',
    exam_id: 'exam-1',
    section_id: 'section-1',
    exam_date: '2026-08-10',
    max_marks: 100,
    passing_marks: 35,
    subject_teacher_staff_member_id: 'staff-1',
    ...overrides,
  }) as ExamPaperRow;
const sheet = (overrides: Partial<MarksSheetRow> = {}) =>
  ({
    id: 'sheet-1',
    version: 2,
    society_id: 'society-1',
    institution_id: 'inst-1',
    exam_paper_id: 'paper-1',
    entered_by_staff_member_id: 'staff-1',
    sheet_status: 1,
    submitted_at: null,
    submitted_by: null,
    locked_at: null,
    locked_by: null,
    created_at: at,
    created_by: 'person-1',
    updated_at: at,
    updated_by: 'person-1',
    ...overrides,
  }) as MarksSheetRow;
const stored = (student: string, marks: string | null, overrides: Partial<MarksLineRow> = {}) =>
  ({
    marks_sheet_id: 'sheet-1',
    student_enrolment_id: student,
    is_absent: marks === null,
    obtained_marks: marks,
    remarks: null,
    created_at: at,
    created_by: 'person-1',
    updated_at: at,
    updated_by: 'person-1',
    ...overrides,
  }) as MarksLineRow;
const student = (id: string): ExamStudent => ({
  studentEnrolmentId: id,
  studentId: `s-${id}`,
  rollNumber: '1',
  firstName: 'Meera',
  lastName: null,
  photoFileId: null,
});

const refusal = async (work: Promise<unknown>) => {
  try {
    await work;
  } catch (error) {
    if (error instanceof AppException) {
      return {
        status: error.status as number,
        code: error.code,
        fields: (error.options.errors ?? []).map((e) => e.field),
      };
    }
    throw error;
  }
  throw new Error('expected a refusal');
};

function build(
  options: {
    paper?: ExamPaperRow | null;
    live?: MarksSheetRow | null;
    lines?: MarksLineRow[];
    roster?: string[];
    own?: { staffMemberId: string; homeInstitutionId: string } | null;
    published?: boolean;
  } = {},
) {
  const tx = {} as Tx;
  const transaction = vi.fn<DatabaseService['transaction']>((_tenant, work) => work(tx));
  const found = options.paper === undefined ? paper() : options.paper;
  const live = options.live === undefined ? null : options.live;
  const findPaper = vi.fn<ExamPaperRepository['find']>().mockResolvedValue(found ?? undefined);
  const findSheet = vi.fn<MarksSheetRepository['find']>().mockResolvedValue(live ?? undefined);
  const findLive = vi.fn<MarksSheetRepository['findLive']>().mockResolvedValue(live ?? undefined);
  const linesOf = vi.fn<MarksSheetRepository['linesOf']>().mockResolvedValue(options.lines ?? []);
  const insert = vi
    .fn<MarksSheetRepository['insert']>()
    .mockImplementation((_tx, values) =>
      Promise.resolve(
        sheet({ ...(values as Partial<MarksSheetRow>), id: 'sheet-new', version: 1 }),
      ),
    );
  const update = vi
    .fn<MarksSheetRepository['update']>()
    .mockImplementation(() => Promise.resolve(sheet({ version: 3 })));
  const removeLines = vi.fn<MarksSheetRepository['removeLines']>().mockResolvedValue();
  const saveLines = vi.fn<MarksSheetRepository['saveLines']>().mockResolvedValue();
  const contextOfPaper = vi.fn<ExamPaperService['contextOfPaper']>().mockResolvedValue(context);
  const contextOfExam = vi.fn<ExamPaperService['contextOfExam']>().mockResolvedValue(context);
  const placedOn = vi
    .fn<ExamPeople['placedOn']>()
    .mockResolvedValue((options.roster ?? ['e1', 'e2', 'e3']).map(student));
  const ownRecord = vi
    .fn<StaffDirectory['ownRecord']>()
    .mockResolvedValue(
      options.own === undefined
        ? { staffMemberId: 'staff-1', homeInstitutionId: 'inst-1' }
        : (options.own ?? undefined),
    );
  const staffNames = vi
    .fn<StaffDirectory['names']>()
    .mockResolvedValue(new Map([['staff-1', 'Asha Rao']]));
  const findExam = vi
    .fn<ExamRepository['find']>()
    .mockResolvedValue({ id: 'exam-1', name: 'Unit Test 1' } as ExamRow);
  const findPublication = vi
    .fn<ResultPublicationRepository['findLive']>()
    .mockResolvedValue(options.published ? ({ id: 'pub-1' } as never) : undefined);
  const forPrincipal = vi
    .fn<ScopeService['forPrincipal']>()
    .mockResolvedValue({ tenant, societyId: 'society-1' } as Awaited<
      ReturnType<ScopeService['forPrincipal']>
    >);
  const requireInstitution = vi.fn<ScopeService['requireInstitution']>().mockResolvedValue(context);
  const tell = vi.fn<MarksSheetNotifier['tell']>().mockResolvedValue();
  const record = vi.fn<AuditService['record']>().mockResolvedValue('audit-1');
  const service = new MarksSheetService(
    { transaction } as unknown as DatabaseService,
    { find: findPaper } as unknown as ExamPaperRepository,
    {
      find: findSheet,
      findLive,
      linesOf,
      insert,
      update,
      removeLines,
      saveLines,
    } as unknown as MarksSheetRepository,
    { contextOfPaper, contextOfExam } as unknown as ExamPaperService,
    { placedOn } as unknown as ExamPeople,
    { find: findExam } as unknown as ExamRepository,
    { findLive: findPublication } as unknown as ResultPublicationRepository,
    new MarksSheetAccess(
      { transaction } as unknown as DatabaseService,
      { find: findSheet } as unknown as MarksSheetRepository,
      { forPrincipal, requireInstitution } as unknown as ScopeService,
    ),
    { tell } as unknown as MarksSheetNotifier,
    { now: () => new Date('2026-08-12T05:00:00.000Z') } as unknown as Clock,
    { ownRecord, names: staffNames } as unknown as StaffDirectory,
    {
      describe: vi.fn<PersonDirectory['describe']>().mockResolvedValue(new Map()),
    } as unknown as PersonDirectory,
    { record } as unknown as AuditService,
  );
  return {
    service,
    findPaper,
    findLive,
    findExam,
    findPublication,
    findSheet,
    requireInstitution,
    tell,
    insert,
    update,
    removeLines,
    saveLines,
    contextOfPaper,
    contextOfExam,
    placedOn,
    record,
  };
}

const mark = (id: string, obtainedMarks: number | null, remarks?: string) => ({
  studentEnrolmentId: id,
  isAbsent: obtainedMarks === null,
  obtainedMarks,
  ...(remarks === undefined ? {} : { remarks }),
});
const save = (lines: ReturnType<typeof mark>[], version?: number) =>
  ({ ...(version === undefined ? {} : { version }), lines }) as SaveMarksSheetDto;

describe('MarksSheetService.read', () => {
  it('shows the roll and no sheet for a paper nobody has marked yet', async () => {
    const t = build();
    const shown = await t.service.read(admin, 'paper-1');
    expect(t.contextOfPaper).toHaveBeenCalledWith(admin, 'paper-1');
    expect(t.placedOn).toHaveBeenCalledWith(expect.anything(), 'section-1', '2026-08-10');
    expect(shown.sheet).toBeNull();
    expect(shown.roster).toHaveLength(3);
    expect(shown.lines).toEqual([]);
  });

  it('shows the live sheet with its lines', async () => {
    const t = build({ live: sheet(), lines: [stored('e1', '40.00')] });
    const shown = await t.service.read(admin, 'paper-1');
    expect(shown.sheet).toMatchObject({ id: 'sheet-1', version: 2, sheetStatus: 1 });
    expect(shown.lines).toMatchObject([{ studentEnrolmentId: 'e1', obtainedMarks: 40 }]);
  });

  it('lets the paper’s own teacher read it, and refuses any other teacher or one away from home', async () => {
    await expect(build().service.read(teacher, 'paper-1')).resolves.toBeDefined();
    expect(
      await refusal(
        build({ own: { staffMemberId: 'staff-2', homeInstitutionId: 'inst-1' } }).service.read(
          teacher,
          'paper-1',
        ),
      ),
    ).toMatchObject({ status: 403, code: 'NOT_ASSIGNED' });
    expect(
      await refusal(
        build({ own: { staffMemberId: 'staff-1', homeInstitutionId: 'inst-2' } }).service.read(
          teacher,
          'paper-1',
        ),
      ),
    ).toMatchObject({ status: 403, code: 'NOT_ASSIGNED' });
    expect(await refusal(build({ own: null }).service.read(teacher, 'paper-1'))).toMatchObject({
      status: 403,
      code: 'NOT_ASSIGNED',
    });
  });

  it('refuses a teacher of a paper with no teacher, and a removed or missing paper is 404', async () => {
    expect(
      await refusal(
        build({ paper: paper({ subject_teacher_staff_member_id: null }) }).service.read(
          teacher,
          'paper-1',
        ),
      ),
    ).toMatchObject({ status: 403 });
    expect(
      await refusal(build({ paper: paper({ status: 0 }) }).service.read(admin, 'paper-1')),
    ).toMatchObject({ status: 404 });
    expect(await refusal(build({ paper: null }).service.read(admin, 'paper-1'))).toMatchObject({
      status: 404,
    });
  });
});

describe('MarksSheetService.save, the first save', () => {
  it('creates the Draft with its lines, entered by the caller’s staff record, and audits it', async () => {
    const t = build();
    const saved = await t.service.save(
      teacher,
      'paper-1',
      save([mark('e1', 40), mark('e2', null), mark('e3', 100, 'full')]),
    );
    expect(saved.created).toBe(true);
    expect(t.findPaper).toHaveBeenCalledWith(expect.anything(), 'paper-1', true);
    expect(t.findLive).toHaveBeenCalledWith(expect.anything(), 'paper-1', true);
    expect(t.insert).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        exam_paper_id: 'paper-1',
        institution_id: 'inst-1',
        academic_year_id: 'year-1',
        entered_by_staff_member_id: 'staff-1',
        created_by: 'person-1',
      }),
    );
    expect(t.saveLines.mock.calls[0]![1]).toHaveLength(3);
    expect(t.saveLines.mock.calls[0]![1][2]).toMatchObject({
      marks_sheet_id: 'sheet-new',
      student_enrolment_id: 'e3',
      obtained_marks: 100,
      remarks: 'full',
      is_absent: false,
    });
    expect(t.record).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ action: 'marks_sheet.created', entityId: 'sheet-new' }),
    );
    expect(saved.sheet.sheet).toMatchObject({ id: 'sheet-new', sheetStatus: 1 });
  });

  it('leaves the entering staff member empty for an Admin with no staff record, or one away from home', async () => {
    for (const own of [null, { staffMemberId: 'staff-9', homeInstitutionId: 'inst-2' }]) {
      const t = build({ own });
      await t.service.save(admin, 'paper-1', save([mark('e1', 1)]));
      expect(t.insert.mock.calls[0]![1]).toMatchObject({ entered_by_staff_member_id: null });
    }
  });

  it('refuses a save that names a version when no sheet is live, as the sheet was cancelled', async () => {
    expect(
      await refusal(build().service.save(admin, 'paper-1', save([mark('e1', 1)], 1))),
    ).toMatchObject({ status: 409, code: 'SHEET_NOT_EDITABLE' });
  });

  it('refuses before touching anything: duplicate students, strangers, marks over the maximum, an other teacher', async () => {
    const t = build();
    expect(
      await refusal(t.service.save(admin, 'paper-1', save([mark('e1', 1), mark('e1', 2)]))),
    ).toMatchObject({ status: 400, fields: ['lines[1].studentEnrolmentId'] });
    expect(t.contextOfPaper).not.toHaveBeenCalled();
    expect(
      await refusal(build().service.save(admin, 'paper-1', save([mark('x', 1)]))),
    ).toMatchObject({ status: 422, code: 'STUDENT_NOT_IN_SECTION' });
    expect(
      await refusal(build().service.save(admin, 'paper-1', save([mark('e1', 100.5)]))),
    ).toMatchObject({ status: 422, code: 'MARKS_ABOVE_MAX', fields: ['lines[0].obtainedMarks'] });
    expect(
      await refusal(
        build({ own: { staffMemberId: 'staff-2', homeInstitutionId: 'inst-1' } }).service.save(
          teacher,
          'paper-1',
          save([mark('e1', 1)]),
        ),
      ),
    ).toMatchObject({ status: 403, code: 'NOT_ASSIGNED' });
    expect(t.insert).not.toHaveBeenCalled();
  });

  it('answers 404 for a removed paper', async () => {
    expect(
      await refusal(
        build({ paper: paper({ status: 0 }) }).service.save(
          admin,
          'paper-1',
          save([mark('e1', 1)]),
        ),
      ),
    ).toMatchObject({ status: 404 });
  });
});

const liveSheet = () =>
  build({
    roster: ['e1', 'e2', 'e3', 'e4'],
    live: sheet(),
    lines: [stored('e1', '40.00'), stored('e2', null), stored('e3', '70.00')],
  });

describe('MarksSheetService.save, a later save', () => {
  it('writes only the lines that changed, removes the ones left out, and audits before and after', async () => {
    const t = liveSheet();
    const saved = await t.service.save(
      admin,
      'paper-1',
      save([mark('e1', 40), mark('e2', 55), mark('e4', 9)], 2),
    );
    expect(saved.created).toBe(false);
    expect(t.removeLines).toHaveBeenCalledWith(expect.anything(), 'sheet-1', ['e3']);
    expect(t.saveLines.mock.calls[0]![1].map((line) => line.student_enrolment_id)).toEqual([
      'e2',
      'e4',
    ]);
    expect(t.update).toHaveBeenCalledWith(expect.anything(), 'sheet-1', { updated_by: 'person-1' });
    const entry = t.record.mock.calls[0]![1];
    expect(entry.action).toBe('marks_sheet.updated');
    expect((entry.before as { lines: unknown[] }).lines).toHaveLength(3);
    expect((entry.after as { lines: unknown[] }).lines).toHaveLength(3);
  });

  it('is a no-op when the lines are the same, in any order: nothing is written', async () => {
    const t = liveSheet();
    const saved = await t.service.save(
      admin,
      'paper-1',
      save([mark('e3', 70), mark('e2', null), mark('e1', 40)], 2),
    );
    expect(saved.created).toBe(false);
    expect(t.update).not.toHaveBeenCalled();
    expect(t.saveLines).not.toHaveBeenCalled();
    expect(t.removeLines).not.toHaveBeenCalled();
    expect(t.record).not.toHaveBeenCalled();
    expect(saved.sheet.sheet).toMatchObject({ version: 2 });
  });

  it('refuses a stale version, and no version at all, with the current one', async () => {
    for (const version of [1, undefined]) {
      const t = liveSheet();
      const error = await t.service
        .save(admin, 'paper-1', save([mark('e1', 1)], version))
        .catch((e: unknown) => e as AppException);
      expect(error).toMatchObject({ status: 409, code: 'VERSION_CONFLICT' });
      expect((error as AppException).options.details).toEqual({ currentVersion: 2 });
    }
  });

  it('edits a Submitted sheet and keeps it Submitted', async () => {
    const t = build({
      roster: ['e1'],
      live: sheet({ sheet_status: 2, submitted_at: at, submitted_by: 'person-1' }),
      lines: [stored('e1', '40.00')],
    });
    const saved = await t.service.save(admin, 'paper-1', save([mark('e1', 41)], 2));
    expect(saved.created).toBe(false);
    expect(t.update).toHaveBeenCalled();
    expect(t.tell).toHaveBeenCalledWith(
      expect.anything(),
      'changed',
      expect.objectContaining({ id: 'sheet-1' }),
      expect.objectContaining({ id: 'paper-1' }),
      expect.objectContaining({ name: 'Unit Test 1' }),
      'person-1',
    );
  });

  it('refuses a correction of a Submitted sheet that leaves a student of the roll out: it stays complete', async () => {
    const t = build({
      roster: ['e1', 'e2'],
      live: sheet({ sheet_status: 2, submitted_at: at, submitted_by: 'person-1' }),
      lines: [stored('e1', '40.00'), stored('e2', '50.00')],
    });
    const error = await t.service
      .save(admin, 'paper-1', save([mark('e1', 41)], 2))
      .catch((e: unknown) => e as AppException);
    expect(error).toMatchObject({ status: 422, code: 'MARKS_INCOMPLETE' });
    expect((error as AppException).options.details).toEqual({ missing: 1 });
    expect(t.removeLines).not.toHaveBeenCalled();
    expect(t.update).not.toHaveBeenCalled();
    const draft = build({ roster: ['e1', 'e2'], live: sheet(), lines: [stored('e1', '40.00')] });
    await draft.service.save(admin, 'paper-1', save([mark('e1', 41)], 2));
    expect(draft.update).toHaveBeenCalled();
  });

  it('tells no one of a change to a Draft, nor of a save that changes nothing in a Submitted sheet', async () => {
    const draft = liveSheet();
    await draft.service.save(admin, 'paper-1', save([mark('e1', 41)], 2));
    expect(draft.tell).not.toHaveBeenCalled();
    const same = build({
      roster: ['e1'],
      live: sheet({ sheet_status: 2, submitted_at: at, submitted_by: 'person-1' }),
      lines: [stored('e1', '40.00')],
    });
    await same.service.save(admin, 'paper-1', save([mark('e1', 40)], 2));
    expect(same.tell).not.toHaveBeenCalled();
  });

  it('never changes a Locked sheet', async () => {
    const t = build({
      live: sheet({ sheet_status: 3, locked_at: at, locked_by: 'admin-1' }),
      lines: [stored('e1', '40.00')],
    });
    expect(
      await refusal(t.service.save(admin, 'paper-1', save([mark('e1', 41)], 2))),
    ).toMatchObject({ status: 409, code: 'SHEET_NOT_EDITABLE' });
    expect(t.update).not.toHaveBeenCalled();
  });
});

const complete = (overrides: Parameters<typeof build>[0] = {}) =>
  build({
    roster: ['e1', 'e2', 'e3'],
    live: sheet(),
    lines: [stored('e1', '40.00'), stored('e2', null), stored('e3', '100.00')],
    ...overrides,
  });

describe('MarksSheetService.submit', () => {
  it('submits a complete Draft, audits it and tells the admins in the same transaction', async () => {
    const t = complete();
    const shown = await t.service.submit(teacher, 'sheet-1', { version: 2 });
    expect(t.requireInstitution).toHaveBeenCalledWith(teacher, 'inst-1');
    expect(t.findPaper).toHaveBeenCalledWith(expect.anything(), 'paper-1', true);
    expect(t.findSheet).toHaveBeenLastCalledWith(expect.anything(), 'sheet-1', true);
    expect(t.update).toHaveBeenCalledWith(
      expect.anything(),
      'sheet-1',
      expect.objectContaining({
        sheet_status: 2,
        submitted_at: new Date('2026-08-12T05:00:00.000Z'),
        submitted_by: 'person-1',
        updated_by: 'person-1',
      }),
    );
    expect(t.record).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        action: 'marks_sheet.submitted',
        before: expect.objectContaining({ sheet_status: 1 }),
        after: expect.objectContaining({ sheet_status: 1 }),
      }),
    );
    expect(t.tell).toHaveBeenCalledWith(
      expect.anything(),
      'submitted',
      expect.objectContaining({ id: 'sheet-1' }),
      expect.objectContaining({ id: 'paper-1' }),
      expect.objectContaining({ name: 'Unit Test 1' }),
      'person-1',
    );
    expect(shown.sheet).toMatchObject({ id: 'sheet-1' });
  });

  it('is 422 MARKS_INCOMPLETE with how many students have no line, and writes and tells no one', async () => {
    const t = complete({ roster: ['e1', 'e2', 'e3', 'e4', 'e5'] });
    const error = await t.service
      .submit(admin, 'sheet-1', { version: 2 })
      .catch((e: unknown) => e as AppException);
    expect(error).toMatchObject({ status: 422, code: 'MARKS_INCOMPLETE' });
    expect((error as AppException).options.details).toEqual({ missing: 2 });
    expect(t.update).not.toHaveBeenCalled();
    expect(t.tell).not.toHaveBeenCalled();
  });

  it('is 422 MARKS_ABOVE_MAX when the paper’s maximum was lowered under the lines', async () => {
    const t = complete({ paper: paper({ max_marks: 90 }) });
    expect(await refusal(t.service.submit(admin, 'sheet-1', { version: 2 }))).toMatchObject({
      status: 422,
      code: 'MARKS_ABOVE_MAX',
    });
  });

  it('is 409 for a stale version and for a sheet that is not Draft', async () => {
    expect(
      await refusal(complete().service.submit(admin, 'sheet-1', { version: 1 })),
    ).toMatchObject({ status: 409, code: 'VERSION_CONFLICT' });
    for (const sheetStatus of [0, 2, 3]) {
      const t = complete({ live: sheet({ sheet_status: sheetStatus }) });
      expect(await refusal(t.service.submit(admin, 'sheet-1', { version: 2 }))).toMatchObject({
        status: 409,
        code: 'INVALID_STATE',
      });
      expect(t.update).not.toHaveBeenCalled();
    }
  });

  it('refuses a teacher who is not the paper’s, and is 404 for a missing sheet or a removed paper', async () => {
    expect(
      await refusal(
        complete({ own: { staffMemberId: 'staff-2', homeInstitutionId: 'inst-1' } }).service.submit(
          teacher,
          'sheet-1',
          { version: 2 },
        ),
      ),
    ).toMatchObject({ status: 403, code: 'NOT_ASSIGNED' });
    expect(
      await refusal(complete({ live: null }).service.submit(admin, 'sheet-1', { version: 2 })),
    ).toMatchObject({ status: 404 });
    expect(
      await refusal(
        complete({ paper: paper({ status: 0 }) }).service.submit(admin, 'sheet-1', { version: 2 }),
      ),
    ).toMatchObject({ status: 404 });
  });
});

const submitted = (
  overrides: Partial<MarksSheetRow> = {},
  options: Parameters<typeof build>[0] = {},
) =>
  build({
    roster: ['e1', 'e2'],
    live: sheet({ sheet_status: 2, submitted_at: at, submitted_by: 'person-9', ...overrides }),
    lines: [stored('e1', '40.00'), stored('e2', null)],
    ...options,
  });

describe('MarksSheetService.lock', () => {
  it('locks a Submitted sheet: the admin who does it is “Verified By”, audited', async () => {
    const t = submitted();
    const shown = await t.service.lock(admin, 'sheet-1', { version: 2 });
    expect(t.findPaper).toHaveBeenCalledWith(expect.anything(), 'paper-1', true);
    expect(t.update).toHaveBeenCalledWith(
      expect.anything(),
      'sheet-1',
      expect.objectContaining({
        sheet_status: 3,
        locked_at: new Date('2026-08-12T05:00:00.000Z'),
        locked_by: 'person-1',
        updated_by: 'person-1',
      }),
    );
    expect(t.record).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        action: 'marks_sheet.locked',
        before: expect.objectContaining({ sheet_status: 2 }),
      }),
    );
    expect(t.tell).not.toHaveBeenCalled();
    expect(shown.sheet).toMatchObject({ id: 'sheet-1' });
  });

  it('is 422 MARKS_INCOMPLETE or MARKS_ABOVE_MAX for lines that Submit would refuse, since the sheet becomes final', async () => {
    const short = submitted({}, { roster: ['e1', 'e2', 'e3'] });
    const error = await short.service
      .lock(admin, 'sheet-1', { version: 2 })
      .catch((e: unknown) => e as AppException);
    expect(error).toMatchObject({ status: 422, code: 'MARKS_INCOMPLETE' });
    expect((error as AppException).options.details).toEqual({ missing: 1 });
    expect(short.update).not.toHaveBeenCalled();
    const high = submitted({}, { paper: paper({ max_marks: 30 }) });
    expect(await refusal(high.service.lock(admin, 'sheet-1', { version: 2 }))).toMatchObject({
      status: 422,
      code: 'MARKS_ABOVE_MAX',
    });
    expect(high.update).not.toHaveBeenCalled();
  });

  it('is 409 for a stale version first, then for a sheet that is not Submitted, changing nothing', async () => {
    expect(await refusal(submitted().service.lock(admin, 'sheet-1', { version: 1 }))).toMatchObject(
      { status: 409, code: 'VERSION_CONFLICT' },
    );
    for (const sheetStatus of [0, 1, 3]) {
      const t = submitted({ sheet_status: sheetStatus });
      expect(await refusal(t.service.lock(admin, 'sheet-1', { version: 2 }))).toMatchObject({
        status: 409,
        code: 'INVALID_STATE',
      });
      expect(t.update).not.toHaveBeenCalled();
    }
  });

  it('is 404 for a sheet that is not there or whose paper was removed', async () => {
    expect(
      await refusal(build({ live: null }).service.lock(admin, 'sheet-1', { version: 2 })),
    ).toMatchObject({ status: 404 });
    expect(
      await refusal(
        build({ live: sheet({ sheet_status: 2 }), paper: paper({ status: 0 }) }).service.lock(
          admin,
          'sheet-1',
          { version: 2 },
        ),
      ),
    ).toMatchObject({ status: 404 });
  });
});

describe('MarksSheetService.cancel', () => {
  const reason = 'Marks were entered on the wrong paper';

  it('cancels a Draft or a Submitted sheet with the reason, audited, keeping the lines', async () => {
    for (const sheetStatus of [1, 2]) {
      const t = build({ live: sheet({ sheet_status: sheetStatus }) });
      await t.service.cancel(admin, 'sheet-1', { version: 2, reason });
      expect(t.update).toHaveBeenCalledWith(
        expect.anything(),
        'sheet-1',
        expect.objectContaining({
          sheet_status: 0,
          cancelled_at: new Date('2026-08-12T05:00:00.000Z'),
          cancelled_by: 'person-1',
          cancel_reason: reason,
        }),
      );
      expect(t.record).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          action: 'marks_sheet.cancelled',
          before: expect.objectContaining({ sheet_status: sheetStatus }),
          after: expect.objectContaining({ cancel_reason: reason }),
        }),
      );
      expect(t.removeLines).not.toHaveBeenCalled();
    }
  });

  it('is 409 for a stale version, a Locked sheet and one already Cancelled', async () => {
    expect(
      await refusal(
        build({ live: sheet() }).service.cancel(admin, 'sheet-1', { version: 1, reason }),
      ),
    ).toMatchObject({ status: 409, code: 'VERSION_CONFLICT' });
    for (const sheetStatus of [0, 3]) {
      const t = build({ live: sheet({ sheet_status: sheetStatus }) });
      expect(
        await refusal(t.service.cancel(admin, 'sheet-1', { version: 2, reason })),
      ).toMatchObject({ status: 409, code: 'INVALID_STATE' });
      expect(t.update).not.toHaveBeenCalled();
    }
  });
});

const owner = principal(1);

const locked = () =>
  sheet({
    sheet_status: 3,
    submitted_at: at,
    submitted_by: 'person-2',
    locked_at: at,
    locked_by: 'person-3',
  });

/** When a mock was first called with the lock flag (its last argument) true. */
const lockedAt = (mock: { mock: { calls: unknown[][]; invocationCallOrder: number[] } }) =>
  mock.mock.calls.flatMap((call, index) =>
    call.at(-1) === true ? [mock.mock.invocationCallOrder[index]!] : [],
  )[0]!;

describe('MarksSheetService.unlock', () => {
  const reason = 'A mark was entered against the wrong student';

  it('takes a Locked sheet back to Submitted, clears the verifier, and audits the reason', async () => {
    const t = build({ live: locked() });
    t.update.mockResolvedValueOnce(sheet({ sheet_status: 2, version: 3, submitted_at: at }));
    await t.service.unlock(owner, 'sheet-1', { version: 2, reason });
    expect(t.update).toHaveBeenCalledWith(
      expect.anything(),
      'sheet-1',
      expect.objectContaining({
        sheet_status: 2,
        locked_at: null,
        locked_by: null,
        updated_by: 'person-1',
      }),
    );
    expect(t.record).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        action: 'marks_sheet.unlocked',
        before: expect.objectContaining({ sheet_status: 3, locked_by: 'person-3' }),
        after: expect.objectContaining({ sheet_status: 2, unlock_reason: reason }),
      }),
    );
    expect(t.removeLines).not.toHaveBeenCalled();
    expect(t.tell).not.toHaveBeenCalled();
  });

  it('holds the exam as publishing does, before it looks for a live publication', async () => {
    const t = build({ live: locked() });
    await t.service.unlock(owner, 'sheet-1', { version: 2, reason });
    expect(t.findExam).toHaveBeenCalledWith(expect.anything(), 'exam-1', true);
    expect(t.findPublication).toHaveBeenCalledWith(expect.anything(), 'exam-1', 'section-1');
    expect(t.findExam.mock.invocationCallOrder[0]).toBeLessThan(
      t.findPublication.mock.invocationCallOrder[0]!,
    );
  });

  it('takes its locks in the order a change of the paper does: the exam, the paper, then the sheet', async () => {
    const t = build({ live: locked() });
    await t.service.unlock(owner, 'sheet-1', { version: 2, reason });
    expect(lockedAt(t.findExam)).toBeLessThan(lockedAt(t.findPaper));
    expect(lockedAt(t.findPaper)).toBeLessThan(lockedAt(t.findSheet));
  });

  it('is 409 RESULT_PUBLISHED while the section’s result is published, changing and auditing nothing', async () => {
    const t = build({ live: locked(), published: true });
    expect(await refusal(t.service.unlock(owner, 'sheet-1', { version: 2, reason }))).toMatchObject(
      { status: 409, code: 'RESULT_PUBLISHED' },
    );
    expect(t.update).not.toHaveBeenCalled();
    expect(t.record).not.toHaveBeenCalled();
  });

  it('is 409 for a stale version first, then for a sheet that is not Locked', async () => {
    expect(
      await refusal(
        build({ live: locked(), published: true }).service.unlock(owner, 'sheet-1', {
          version: 1,
          reason,
        }),
      ),
    ).toMatchObject({ status: 409, code: 'VERSION_CONFLICT' });
    for (const sheetStatus of [0, 1, 2]) {
      const t = build({ live: sheet({ sheet_status: sheetStatus }), published: true });
      expect(
        await refusal(t.service.unlock(owner, 'sheet-1', { version: 2, reason })),
      ).toMatchObject({ status: 409, code: 'INVALID_STATE' });
      expect(t.update).not.toHaveBeenCalled();
      expect(t.findPublication).not.toHaveBeenCalled();
    }
  });

  it('is 404 for a sheet out of reach, and for one whose paper was removed', async () => {
    expect(
      await refusal(build({ live: null }).service.unlock(owner, 'sheet-1', { version: 2, reason })),
    ).toMatchObject({ status: 404 });
    expect(
      await refusal(
        build({ live: locked(), paper: paper({ status: 0 }) }).service.unlock(owner, 'sheet-1', {
          version: 2,
          reason,
        }),
      ),
    ).toMatchObject({ status: 404 });
  });
});

const asked = (marks: object[]) => ({ marks }) as SaveStudentMarksDto;
const one = (examPaperId: string, obtainedMarks: number | null, remarks?: string) => ({
  examPaperId,
  isAbsent: obtainedMarks === null,
  obtainedMarks,
  ...(remarks === undefined ? {} : { remarks }),
});

describe('MarksSheetService.saveStudent', () => {
  const otherPaper = paper({ id: 'paper-2', subject_teacher_staff_member_id: 'staff-2' });
  /** Two papers of the exam, `s-e1` on the roll of both; the first has a Draft sheet, the second none. */
  function twoPapers(options: Parameters<typeof build>[0] = {}) {
    const t = build({
      live: null,
      lines: [stored('e2', '30.00')],
      roster: ['e1', 'e2'],
      ...options,
    });
    t.findPaper.mockImplementation((_tx, id) =>
      Promise.resolve(id === 'paper-2' ? otherPaper : paper()),
    );
    t.findLive.mockImplementation((_tx, id) =>
      Promise.resolve(id === 'paper-1' ? (options.live ?? undefined) : undefined),
    );
    return t;
  }

  it('writes the student’s line on each paper: in the order asked: the second paper gets a Draft, the first paper’s Draft changes', async () => {
    const t = twoPapers({ live: sheet() });
    const saved = await t.service.saveStudent(
      admin,
      'exam-1',
      's-e1',
      asked([one('paper-2', null), one('paper-1', 55, 'ok')]),
    );
    expect(t.contextOfExam).toHaveBeenCalledWith(admin, 'exam-1');
    expect(t.findPaper.mock.calls.map((call) => [call[1], call[2]])).toEqual([
      ['paper-1', true],
      ['paper-2', true],
    ]);
    expect(t.saveLines.mock.calls[1]![1]).toEqual([
      expect.objectContaining({
        marks_sheet_id: 'sheet-1',
        student_enrolment_id: 'e1',
        obtained_marks: 55,
        remarks: 'ok',
      }),
    ]);
    expect(t.insert).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ exam_paper_id: 'paper-2' }),
    );
    expect(saved).toMatchObject({
      examId: 'exam-1',
      studentId: 's-e1',
      marks: [
        { examPaperId: 'paper-2', isAbsent: true, obtainedMarks: null, remarks: null },
        { examPaperId: 'paper-1', isAbsent: false, obtainedMarks: 55, remarks: 'ok' },
      ],
    });
    expect(t.record.mock.calls.map((call) => call[1].action)).toEqual([
      'marks_sheet.created',
      'marks_sheet.updated',
    ]);
  });

  describe('the remark a line already holds', () => {
    const held = [stored('e1', '50.00', { remarks: 'good' }), stored('e2', '30.00')];
    const remarkSaved = async (entry: object) => {
      const t = twoPapers({ live: sheet(), lines: held });
      const saved = await t.service.saveStudent(admin, 'exam-1', 's-e1', asked([entry]));
      return { t, saved };
    };

    it('stays when the request leaves remarks out, and comes back with the line', async () => {
      const { t, saved } = await remarkSaved(one('paper-1', 55));
      expect(t.saveLines.mock.calls[0]![1]).toEqual([
        expect.objectContaining({
          student_enrolment_id: 'e1',
          obtained_marks: 55,
          remarks: 'good',
        }),
      ]);
      expect(saved.marks[0]).toMatchObject({ obtainedMarks: 55, remarks: 'good' });
    });

    it('is replaced by a remark sent, and cleared by an explicit null', async () => {
      const changed = await remarkSaved(one('paper-1', 55, 'better'));
      expect(changed.saved.marks[0]!.remarks).toBe('better');
      const cleared = await remarkSaved({ ...one('paper-1', 55), remarks: null });
      expect(cleared.t.saveLines.mock.calls[0]![1]).toEqual([
        expect.objectContaining({ student_enrolment_id: 'e1', remarks: null }),
      ]);
      expect(cleared.saved.marks[0]!.remarks).toBeNull();
    });

    it('is kept as sent with the first mark of a paper that has no sheet yet', async () => {
      const t = twoPapers({ live: sheet(), lines: held });
      const saved = await t.service.saveStudent(
        admin,
        'exam-1',
        's-e1',
        asked([one('paper-2', 40, 'x')]),
      );
      expect(t.saveLines.mock.calls[0]![1]).toEqual([
        expect.objectContaining({ student_enrolment_id: 'e1', obtained_marks: 40, remarks: 'x' }),
      ]);
      expect(saved.marks[0]!.remarks).toBe('x');
    });

    it('is nothing on a paper that has no sheet yet, and a mark that changes nothing writes nothing', async () => {
      const t = twoPapers({ live: sheet(), lines: held });
      const saved = await t.service.saveStudent(
        admin,
        'exam-1',
        's-e1',
        asked([one('paper-2', 40)]),
      );
      expect(saved.marks[0]!.remarks).toBeNull();
      const same = await remarkSaved(one('paper-1', 50));
      expect(same.t.saveLines).not.toHaveBeenCalled();
    });
  });

  it('leaves the other students of a sheet as they are, and writes nothing for a mark that is already there', async () => {
    const t = twoPapers({ live: sheet() });
    await t.service.saveStudent(admin, 'exam-1', 's-e2', asked([one('paper-1', 30)]));
    expect(t.saveLines).not.toHaveBeenCalled();
    expect(t.removeLines).not.toHaveBeenCalled();
    expect(t.update).not.toHaveBeenCalled();
  });

  it('tells the admins when a Submitted sheet changes, and not when a Draft does', async () => {
    const open = twoPapers({ live: sheet({ sheet_status: 2 }) });
    await open.service.saveStudent(admin, 'exam-1', 's-e1', asked([one('paper-1', 5)]));
    expect(open.tell).toHaveBeenCalledWith(
      expect.anything(),
      'changed',
      expect.anything(),
      expect.objectContaining({ id: 'paper-1' }),
      expect.anything(),
      'person-1',
    );
    const draft = twoPapers({ live: sheet() });
    await draft.service.saveStudent(admin, 'exam-1', 's-e1', asked([one('paper-1', 5)]));
    expect(draft.tell).not.toHaveBeenCalled();
  });

  it('is 409 SHEET_NOT_EDITABLE for a Locked sheet', async () => {
    const t = twoPapers({ live: sheet({ sheet_status: 3 }) });
    expect(
      await refusal(t.service.saveStudent(admin, 'exam-1', 's-e1', asked([one('paper-1', 5)]))),
    ).toMatchObject({ status: 409, code: 'SHEET_NOT_EDITABLE' });
  });

  it('is 400 for a paper named twice or marks that disagree with Absent, before reading anything', async () => {
    const t = twoPapers();
    expect(
      await refusal(
        t.service.saveStudent(
          admin,
          'exam-1',
          's-e1',
          asked([one('paper-1', 1), one('paper-1', 2), { ...one('paper-2', 3), isAbsent: true }]),
        ),
      ),
    ).toMatchObject({ status: 400, fields: ['marks[1].examPaperId', 'marks[2].obtainedMarks'] });
    expect(t.contextOfExam).not.toHaveBeenCalled();
  });

  it('is 404 for a paper that is removed, missing or of another exam', async () => {
    for (const found of [paper({ status: 0 }), paper({ exam_id: 'exam-9' }), null]) {
      const t = build({ paper: found });
      expect(
        await refusal(t.service.saveStudent(admin, 'exam-1', 's-e1', asked([one('paper-1', 5)]))),
      ).toMatchObject({ status: 404 });
    }
  });

  it('is 422 STUDENT_NOT_IN_SECTION for a paper whose roll does not hold the student, and MARKS_ABOVE_MAX', async () => {
    expect(
      await refusal(
        build().service.saveStudent(admin, 'exam-1', 's-stranger', asked([one('paper-1', 5)])),
      ),
    ).toMatchObject({
      status: 422,
      code: 'STUDENT_NOT_IN_SECTION',
      fields: ['marks[0].examPaperId'],
    });
    const t = twoPapers();
    expect(
      await refusal(t.service.saveStudent(admin, 'exam-1', 's-e1', asked([one('paper-1', 100.5)]))),
    ).toMatchObject({ status: 422, code: 'MARKS_ABOVE_MAX', fields: ['marks[0].obtainedMarks'] });
    expect(t.insert).not.toHaveBeenCalled();
  });

  it('lets a teacher mark only the papers they teach, and refuses before writing anything', async () => {
    const mine = twoPapers();
    await mine.service.saveStudent(teacher, 'exam-1', 's-e1', asked([one('paper-1', 5)]));
    expect(mine.insert).toHaveBeenCalledOnce();
    const both = twoPapers();
    expect(
      await refusal(
        both.service.saveStudent(
          teacher,
          'exam-1',
          's-e1',
          asked([one('paper-1', 5), one('paper-2', 6)]),
        ),
      ),
    ).toMatchObject({ status: 403, code: 'NOT_ASSIGNED' });
    expect(both.insert).not.toHaveBeenCalled();
  });
});
