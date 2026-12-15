import type { AuthorRef } from '../../common/http/author-stamps.js';
import type { ExamPaperRow } from './exam-paper.repository.js';
import type { MarksLineRow, MarksSheetRow } from './marks-sheet.repository.js';
import type { MarksSheetListRow } from './marks-sheet.repository.js';
import { marksSheetResource, marksSheetSummary } from './marks-sheet.resource.js';

const at = new Date('2026-08-10T06:00:00.000Z');
const paper = {
  id: 'paper-1',
  exam_id: 'exam-1',
  section_id: 'section-1',
  exam_date: '2026-08-10',
  max_marks: 100,
  passing_marks: 35,
} as ExamPaperRow;
const sheet = (overrides: Partial<MarksSheetRow> = {}) =>
  ({
    id: 'sheet-1',
    version: 2,
    sheet_status: 1,
    entered_by_staff_member_id: 'staff-1',
    submitted_at: null,
    submitted_by: null,
    locked_at: null,
    locked_by: null,
    cancelled_at: null,
    cancelled_by: null,
    cancel_reason: null,
    created_at: at,
    created_by: 'person-1',
    updated_at: at,
    updated_by: 'person-1',
    ...overrides,
  }) as MarksSheetRow;
const line = {
  student_enrolment_id: 'enrolment-1',
  is_absent: false,
  obtained_marks: '87.50',
  remarks: null,
  created_at: at,
  created_by: 'person-1',
  updated_at: at,
  updated_by: 'person-1',
} as MarksLineRow;
const people = new Map<string, AuthorRef>([
  ['person-1', { id: 'person-1', displayName: 'Asha Rao', roleName: 'Teacher' }],
  ['admin-1', { id: 'admin-1', displayName: 'Dev Nair', roleName: 'Admin' }],
]);
const roster = [
  {
    studentEnrolmentId: 'enrolment-1',
    studentId: 'student-1',
    rollNumber: '1',
    firstName: 'Meera',
    lastName: null,
    photoFileId: 'file-1',
  },
];

describe('marksSheetResource', () => {
  it('shows a paper that has no sheet yet with its roll and no lines', () => {
    expect(marksSheetResource(paper, undefined, [], roster, new Map(), people)).toEqual({
      sheet: null,
      paper: {
        id: 'paper-1',
        examId: 'exam-1',
        sectionId: 'section-1',
        examDate: '2026-08-10',
        maxMarks: 100,
        passingMarks: 35,
      },
      roster,
      lines: [],
    });
  });

  it('shows a Draft with its marks as numbers, who entered it and who made each line', () => {
    const shown = marksSheetResource(
      paper,
      sheet(),
      [
        line,
        { ...line, student_enrolment_id: 'enrolment-2', is_absent: true, obtained_marks: null },
      ],
      roster,
      new Map([['staff-1', 'Asha Rao']]),
      people,
    );
    expect(shown.sheet).toMatchObject({
      id: 'sheet-1',
      version: 2,
      sheetStatus: 1,
      enteredBy: { id: 'staff-1', displayName: 'Asha Rao' },
      submittedAt: null,
      submittedBy: null,
      lockedAt: null,
      lockedBy: null,
      cancelledAt: null,
      cancelledBy: null,
      cancelReason: null,
      createdBy: { displayName: 'Asha Rao' },
    });
    expect(shown.lines).toMatchObject([
      { studentEnrolmentId: 'enrolment-1', isAbsent: false, obtainedMarks: 87.5 },
      { studentEnrolmentId: 'enrolment-2', isAbsent: true, obtainedMarks: null },
    ]);
  });

  it('shows who submitted and who verified a Locked sheet, and none entered by a person off the staff', () => {
    const locked = sheet({
      sheet_status: 3,
      entered_by_staff_member_id: null,
      submitted_at: at,
      submitted_by: 'person-1',
      locked_at: at,
      locked_by: 'admin-1',
    });
    const shown = marksSheetResource(paper, locked, [], roster, new Map(), people).sheet!;
    expect(shown.enteredBy).toBeNull();
    expect(shown.submittedBy).toMatchObject({ displayName: 'Asha Rao' });
    expect(shown.lockedBy).toMatchObject({ displayName: 'Dev Nair' });
    expect(shown.lockedAt).toBe('2026-08-10T06:00:00.000Z');
  });
});

describe('marksSheetResource, a Cancelled sheet', () => {
  it('shows who cancelled it, when and why, and keeps its lines', () => {
    const cancelled = sheet({
      sheet_status: 0,
      cancelled_at: at,
      cancelled_by: 'admin-1',
      cancel_reason: 'Wrong paper',
    });
    const shown = marksSheetResource(paper, cancelled, [line], roster, new Map(), people);
    expect(shown.sheet).toMatchObject({
      sheetStatus: 0,
      cancelledAt: '2026-08-10T06:00:00.000Z',
      cancelledBy: { displayName: 'Dev Nair' },
      cancelReason: 'Wrong paper',
    });
    expect(shown.lines).toHaveLength(1);
  });
});

describe('marksSheetSummary', () => {
  it('shows a Draft nobody entered with empty names, as the counts the database sends them', () => {
    const row = {
      ...sheet({ entered_by_staff_member_id: null }),
      institution_id: 'inst-1',
      exam_paper_id: 'paper-1',
      exam_id: 'exam-1',
      exam_name: 'Unit Test 1',
      subject_id: 'subject-1',
      section_id: 'section-1',
      exam_date: '2026-08-10',
      max_marks: 100,
      passing_marks: 35,
      line_count: '0',
      absent_count: '0',
    } as MarksSheetListRow;
    const shown = marksSheetSummary(
      row,
      { subjects: new Map(), staff: new Map(), sections: new Map() },
      people,
    );
    expect(shown).toMatchObject({
      enteredBy: null,
      submittedAt: null,
      submittedBy: null,
      studentCount: 0,
      absentCount: 0,
      paper: { subject: { id: 'subject-1', name: '' }, sectionName: null, className: null },
    });
  });
});
