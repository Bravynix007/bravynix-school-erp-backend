import { Injectable } from '@nestjs/common';
import type { Principal } from '../../common/auth/access-token-verifier.js';
import { DatabaseService } from '../../platform/database/index.js';
import { ScopeService } from '../../platform/tenancy/index.js';
import { AcademicYearDirectory, SectionDirectory, TeachingStaff } from '../academic-setup/index.js';
import { ResultPublicationRepository } from './result-publication.repository.js';

/** How many results the teacher's home screen shows (API design 10.27). */
const RECENT_RESULTS = 3;

/** A published section result as the teacher's home screen lists it. */
export interface RecentResultCard {
  publicationId: string;
  exam: { id: string; name: string; examType: number };
  section: { id: string; name: string | null; className: string | null };
  publishedAt: string;
  totalStudents: number;
  passedStudents: number;
  classAveragePercentage: string | null;
}

/**
 * HOME-01 (API design 10.27): the results most recently published for the sections a teacher leads or teaches, in the
 * Institution's current year. A teacher at an Institution that is not their home has no sections there, so they have none.
 */
@Injectable()
export class RecentResultsService {
  constructor(
    private readonly database: DatabaseService,
    private readonly publications: ResultPublicationRepository,
    private readonly scope: ScopeService,
    private readonly teaching: TeachingStaff,
    private readonly sections: SectionDirectory,
    private readonly years: AcademicYearDirectory,
  ) {}

  async forTeacher(principal: Principal, institutionId: string): Promise<RecentResultCard[]> {
    const context = await this.scope.requireInstitution(principal, institutionId);
    return this.database.transaction(context.tenant, async (tx) => {
      const own = await this.teaching.ownSectionIds(tx, principal.personId, institutionId);
      if (own.size === 0) return [];
      const yearId = await this.years.currentId(tx, institutionId);
      if (yearId === null) return [];
      const rows = await this.publications.recentOf(tx, [...own], yearId, RECENT_RESULTS);
      const names = await this.sections.names(tx, [...new Set(rows.map((row) => row.section_id))]);
      return rows.map((row) => ({
        publicationId: row.publication_id,
        exam: { id: row.exam_id, name: row.exam_name, examType: row.exam_type },
        section: {
          id: row.section_id,
          name: names.get(row.section_id)?.displayName ?? null,
          className: names.get(row.section_id)?.className ?? null,
        },
        publishedAt: row.published_at.toISOString(),
        totalStudents: row.total_students,
        passedStudents: row.passed_students,
        classAveragePercentage: row.class_average_percentage,
      }));
    });
  }
}
