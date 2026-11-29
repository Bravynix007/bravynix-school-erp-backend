import type { Tx } from '../../platform/database/index.js';
import type { Notice, Notifications } from '../../platform/notifications/index.js';
import type { ExamPeople } from './exam-people.js';
import type { ExamRow } from './exam.repository.js';
import { ResultPublicationNotifier } from './result-publication.notifier.js';
import type { ResultPublicationRow } from './result-publication.repository.js';

const tx = {} as Tx;
const exam = { id: 'exam-1', name: 'Term 1' } as ExamRow;
const publication = {
  id: 'publication-1',
  society_id: 'society-1',
  institution_id: 'inst-1',
  section_id: 'section-1',
  published_at: new Date('2026-09-01T05:00:00.000Z'),
} as ResultPublicationRow;

function build(guardians: { userId: string; studentId: string }[]) {
  const notified: Notice[] = [];
  const notify = vi.fn<Notifications['notify']>((_tx, notice) => {
    notified.push(notice);
    return Promise.resolve('job');
  });
  const guardianReceivers = vi.fn<ExamPeople['guardianReceivers']>().mockResolvedValue(guardians);
  const notifier = new ResultPublicationNotifier(
    { notify } as unknown as Notifications,
    { guardianReceivers } as unknown as ExamPeople,
  );
  return { notifier, notified, notify, guardianReceivers };
}

describe('ResultPublicationNotifier.published', () => {
  it('tells the guardians, with the child, of the students whose result was published, as the publisher', async () => {
    const t = build([
      { userId: 'mother', studentId: 'child-1' },
      { userId: 'aunt', studentId: 'child-2' },
      { userId: 'mother', studentId: 'child-3' },
    ]);
    await t.notifier.published(
      tx,
      exam,
      publication,
      new Set(['child-1', 'child-3']),
      '2026-08-11',
      'admin-1',
    );
    expect(t.guardianReceivers).toHaveBeenCalledWith(tx, 'section-1', '2026-08-11');
    expect(t.notify).toHaveBeenCalledWith(tx, expect.anything(), 'admin-1');
    expect(t.notified).toHaveLength(1);
    expect(t.notified[0]!.sourceKey).toBe('result:publication-1');
    expect(t.notified[0]!.receivers).toEqual([
      { userId: 'mother', studentId: 'child-1' },
      { userId: 'mother', studentId: 'child-3' },
    ]);
  });

  it('tells no one when no published student has a guardian with a login', async () => {
    const t = build([{ userId: 'aunt', studentId: 'child-2' }]);
    await t.notifier.published(
      tx,
      exam,
      publication,
      new Set(['child-1']),
      '2026-08-11',
      'admin-1',
    );
    expect(t.notify).not.toHaveBeenCalled();
  });
});
