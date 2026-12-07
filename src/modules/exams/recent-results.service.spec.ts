import type { Principal } from '../../common/auth/access-token-verifier.js';
import type { DatabaseService, Tx } from '../../platform/database/index.js';
import type { ScopeService } from '../../platform/tenancy/index.js';
import type {
  AcademicYearDirectory,
  SectionDirectory,
  TeachingStaff,
} from '../academic-setup/index.js';
import type { ResultPublicationRepository } from './result-publication.repository.js';
import { RecentResultsService } from './recent-results.service.js';

const principal = { personId: 'person-1' } as Principal;

function build(own: string[], yearId: string | null) {
  const database = {
    transaction: vi
      .fn<(tenant: unknown, work: (tx: Tx) => unknown) => unknown>()
      .mockImplementation((_tenant: unknown, work: (tx: Tx) => unknown) => work({} as Tx)),
  };
  const publications = {
    recentOf: vi.fn<ResultPublicationRepository['recentOf']>().mockResolvedValue([
      {
        publication_id: 'p1',
        section_id: 'section-a',
        published_at: new Date('2026-11-10T05:00:00.000Z'),
        exam_id: 'exam-1',
        exam_name: 'Unit Test 1',
        exam_type: 1,
        total_students: 30,
        passed_students: 28,
        class_average_percentage: '71.50',
      },
    ]),
  };
  const scope = {
    requireInstitution: vi
      .fn<ScopeService['requireInstitution']>()
      .mockResolvedValue({ institutionId: 'i', societyId: 's', tenant: {} }),
  };
  const teaching = {
    ownSectionIds: vi.fn<TeachingStaff['ownSectionIds']>().mockResolvedValue(new Set(own)),
  };
  const sections = {
    names: vi
      .fn<SectionDirectory['names']>()
      .mockResolvedValue(
        new Map([['section-a', { displayName: 'A', classId: 'c', className: '10th' }]]),
      ),
  };
  const years = {
    currentId: vi.fn<AcademicYearDirectory['currentId']>().mockResolvedValue(yearId),
  };
  const service = new RecentResultsService(
    database as unknown as DatabaseService,
    publications as unknown as ResultPublicationRepository,
    scope as unknown as ScopeService,
    teaching as unknown as TeachingStaff,
    sections as unknown as SectionDirectory,
    years as unknown as AcademicYearDirectory,
  );
  return { service, publications };
}

describe('RecentResultsService.forTeacher', () => {
  it('lists the latest publications of the sections the teacher has, with the names of the sections', async () => {
    const { service, publications } = build(['section-a'], 'year-1');
    expect(await service.forTeacher(principal, 'i')).toEqual([
      {
        publicationId: 'p1',
        exam: { id: 'exam-1', name: 'Unit Test 1', examType: 1 },
        section: { id: 'section-a', name: 'A', className: '10th' },
        publishedAt: '2026-11-10T05:00:00.000Z',
        totalStudents: 30,
        passedStudents: 28,
        classAveragePercentage: '71.50',
      },
    ]);
    expect(publications.recentOf).toHaveBeenCalledWith(
      expect.anything(),
      ['section-a'],
      'year-1',
      3,
    );
  });

  it('has none for a teacher with no section or an Institution with no current year', async () => {
    const noSection = build([], 'year-1');
    expect(await noSection.service.forTeacher(principal, 'i')).toEqual([]);
    const noYear = build(['section-a'], null);
    expect(await noYear.service.forTeacher(principal, 'i')).toEqual([]);
    expect(noYear.publications.recentOf).not.toHaveBeenCalled();
  });
});
