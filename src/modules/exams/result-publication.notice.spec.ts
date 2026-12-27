import type { ExamRow } from './exam.repository.js';
import { resultPublishedNotice } from './result-publication.notice.js';
import type { ResultPublicationRow } from './result-publication.repository.js';

const exam = { id: 'exam-1', name: 'Term 1' } as ExamRow;
const publication = {
  id: 'publication-1',
  society_id: 'society-1',
  institution_id: 'inst-1',
  published_at: new Date('2026-09-01T05:00:00.000Z'),
} as ResultPublicationRow;

describe('resultPublishedNotice', () => {
  it('tells the guardians the result is out, once per publication, opening the result and showing no mark', () => {
    const receivers = [{ userId: 'user-1', studentId: 'student-1' }];
    expect(resultPublishedNotice(exam, publication, receivers)).toEqual({
      societyId: 'society-1',
      institutionId: 'inst-1',
      sourceKey: 'result:publication-1',
      occurredAt: publication.published_at,
      category: 4,
      tab: 1,
      title: 'Exam result published',
      body: 'Term 1: the result is out.',
      template: { key: 'exams.result_published', params: { examName: 'Term 1' } },
      target: { type: 5, id: 'publication-1' },
      receivers,
    });
  });
});
