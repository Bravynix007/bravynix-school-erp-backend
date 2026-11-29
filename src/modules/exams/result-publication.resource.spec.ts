import type { ResultPublicationRow } from './result-publication.repository.js';
import { resultPublicationResource } from './result-publication.resource.js';

const row = {
  id: 'publication-1',
  exam_id: 'exam-1',
  section_id: 'section-1',
  publication_status: 1,
  published_at: new Date('2026-09-01T05:00:00.000Z'),
  total_students: 30,
  passed_students: 28,
  class_average_percentage: '71.50',
  withdrawn_at: null,
  withdraw_reason: null,
} as ResultPublicationRow;

describe('resultPublicationResource', () => {
  it('shows a Published result with the average as a number', () => {
    expect(resultPublicationResource(row)).toEqual({
      id: 'publication-1',
      examId: 'exam-1',
      sectionId: 'section-1',
      publicationStatus: 1,
      publishedAt: '2026-09-01T05:00:00.000Z',
      totalStudents: 30,
      passedStudents: 28,
      classAveragePercentage: 71.5,
      withdrawnAt: null,
      withdrawReason: null,
    });
  });

  it('shows a withdrawn one with when and why, and no average for a section without marks', () => {
    expect(
      resultPublicationResource({
        ...row,
        publication_status: 0,
        class_average_percentage: null,
        withdrawn_at: new Date('2026-09-02T05:00:00.000Z'),
        withdraw_reason: 'Wrong marks',
      }),
    ).toMatchObject({
      publicationStatus: 0,
      classAveragePercentage: null,
      withdrawnAt: '2026-09-02T05:00:00.000Z',
      withdrawReason: 'Wrong marks',
    });
  });
});
