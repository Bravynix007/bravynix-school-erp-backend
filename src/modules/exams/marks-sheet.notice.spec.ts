import type { MarksSheetRow } from './marks-sheet.repository.js';
import { marksSheetNotice } from './marks-sheet.notice.js';

const sheet = {
  id: 'sheet-1',
  version: 4,
  society_id: 'society-1',
  institution_id: 'inst-1',
  submitted_at: new Date('2026-08-12T05:00:00.000Z'),
  updated_at: new Date('2026-08-13T05:00:00.000Z'),
} as MarksSheetRow;
const about = { examName: 'Unit Test 1', subjectName: 'Mathematics', sectionLabel: '10th A' };
const receivers = [{ userId: 'user-1' }, { userId: 'user-2' }];

describe('marksSheetNotice', () => {
  it('tells the admins the marks were submitted, once per sheet, opening the sheet', () => {
    expect(marksSheetNotice('submitted', sheet, about, receivers)).toEqual({
      societyId: 'society-1',
      institutionId: 'inst-1',
      sourceKey: 'marks-submitted:sheet-1',
      occurredAt: sheet.updated_at,
      category: 7,
      tab: 1,
      title: 'Marks submitted',
      body: 'Unit Test 1: the Mathematics marks of 10th A were submitted for checking.',
      template: { key: 'exams.marks_sheet', params: { event: 'submitted', ...about } },
      target: { type: 9, id: 'sheet-1' },
      receivers,
    });
  });

  it('tells them a Submitted sheet changed, once per version, so each correction is a new notice', () => {
    const notice = marksSheetNotice('changed', sheet, about, receivers);
    expect(notice).toMatchObject({
      sourceKey: 'marks-changed:sheet-1:v4',
      occurredAt: sheet.updated_at,
      title: 'Marks changed',
      body: 'Unit Test 1: the Mathematics marks of 10th A were changed after they were submitted.',
    });
    expect(marksSheetNotice('changed', { ...sheet, version: 5 }, about, receivers).sourceKey).toBe(
      'marks-changed:sheet-1:v5',
    );
  });

  it('carries no mark and no student', () => {
    const { body, title } = marksSheetNotice('changed', sheet, about, receivers);
    expect(`${title} ${body}`).not.toMatch(/\d+(\.\d+)? (of|out)|student/i);
  });
});
