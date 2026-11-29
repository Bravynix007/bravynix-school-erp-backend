import type { Tx } from '../../platform/database/index.js';
import type { GrantDirectory } from '../../platform/identity/index.js';
import type { Notice, Notifications } from '../../platform/notifications/index.js';
import type { SectionDirectory, SubjectDirectory } from '../academic-setup/index.js';
import type { ExamPaperRow } from './exam-paper.repository.js';
import type { ExamRow } from './exam.repository.js';
import type { MarksSheetRow } from './marks-sheet.repository.js';
import { MarksSheetNotifier } from './marks-sheet.notifier.js';

const tx = {} as Tx;
const sheet = {
  id: 'sheet-1',
  version: 2,
  society_id: 'society-1',
  institution_id: 'inst-1',
  submitted_at: new Date('2026-08-12T05:00:00.000Z'),
  updated_at: new Date('2026-08-12T05:00:00.000Z'),
} as MarksSheetRow;
const paper = { id: 'paper-1', subject_id: 'subject-1', section_id: 'section-1' } as ExamPaperRow;
const exam = { id: 'exam-1', name: 'Unit Test 1' } as ExamRow;

function build(options: { owners?: string[]; admins?: string[]; section?: boolean } = {}) {
  const notified: Notice[] = [];
  const notify = vi.fn<Notifications['notify']>((_tx, notice) => {
    notified.push(notice);
    return Promise.resolve('job');
  });
  const societyOwners = vi
    .fn<GrantDirectory['societyOwners']>()
    .mockResolvedValue((options.owners ?? []).map((id) => ({ id }) as never));
  const adminUserIds = vi
    .fn<GrantDirectory['adminUserIds']>()
    .mockResolvedValue(options.admins ?? []);
  const subjectNames = vi
    .fn<SubjectDirectory['names']>()
    .mockResolvedValue(new Map([['subject-1', 'Mathematics']]));
  const sectionNames = vi
    .fn<SectionDirectory['names']>()
    .mockResolvedValue(
      options.section === false
        ? new Map()
        : new Map([['section-1', { displayName: 'A', classId: 'class-1', className: '10th' }]]),
    );
  const notifier = new MarksSheetNotifier(
    { notify } as unknown as Notifications,
    { societyOwners, adminUserIds } as unknown as GrantDirectory,
    { names: subjectNames } as unknown as SubjectDirectory,
    { names: sectionNames } as unknown as SectionDirectory,
  );
  return { notifier, notified, notify, societyOwners, adminUserIds };
}

describe('MarksSheetNotifier.tell', () => {
  it('tells the Society’s Owners and the Institution’s Admins once each, except the person who did it', async () => {
    const t = build({
      owners: ['owner-1', 'admin-1'],
      admins: ['admin-1', 'admin-2', 'teacher-1'],
    });
    await t.notifier.tell(tx, 'submitted', sheet, paper, exam, 'teacher-1');
    expect(t.societyOwners).toHaveBeenCalledWith('society-1');
    expect(t.adminUserIds).toHaveBeenCalledWith('society-1', 'inst-1');
    expect(t.notified).toHaveLength(1);
    expect(t.notified[0]).toMatchObject({
      sourceKey: 'marks-submitted:sheet-1',
      body: 'Unit Test 1: the Mathematics marks of 10th A were submitted for checking.',
      receivers: [{ userId: 'owner-1' }, { userId: 'admin-1' }, { userId: 'admin-2' }],
    });
    expect(t.notify.mock.calls[0]![2]).toBe('teacher-1');
  });

  it('says what it can when a name is gone, and tells a change as a change', async () => {
    const t = build({ admins: ['admin-1'], section: false });
    await t.notifier.tell(tx, 'changed', sheet, paper, exam, 'teacher-1');
    expect(t.notified[0]).toMatchObject({
      sourceKey: 'marks-changed:sheet-1:v2',
      body: 'Unit Test 1: the Mathematics marks of the section were changed after they were submitted.',
    });
  });

  it('writes nothing when the person who did it is the only admin', async () => {
    const t = build({ owners: ['admin-1'], admins: ['admin-1'] });
    await t.notifier.tell(tx, 'submitted', sheet, paper, exam, 'admin-1');
    expect(t.notify).not.toHaveBeenCalled();
  });
});
