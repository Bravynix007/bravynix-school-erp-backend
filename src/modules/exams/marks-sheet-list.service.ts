import { Injectable } from '@nestjs/common';
import type { Principal } from '../../common/auth/access-token-verifier.js';
import { ApiResult } from '../../common/http/api-result.js';
import { DatabaseService } from '../../platform/database/index.js';
import { PersonDirectory } from '../../platform/identity/index.js';
import { ScopeService } from '../../platform/tenancy/index.js';
import {
  AcademicYearDirectory,
  SectionDirectory,
  StaffDirectory,
  SubjectDirectory,
} from '../academic-setup/index.js';
import type { ListMarksSheetsQueryDto } from './marks-sheet.dto.js';
import { MarksSheetRepository } from './marks-sheet.repository.js';
import { marksSheetSummary, type MarksSheetSummary } from './marks-sheet.resource.js';
import { SheetStatus } from './marks-sheet.rules.js';

/**
 * EXM-17 (API design 10.15): the marks sheets of an Institution's year in one state, "to verify" (Submitted) by default,
 * for a Society Owner and an Institution Admin. The longest-waiting come first.
 */
@Injectable()
export class MarksSheetListService {
  constructor(
    private readonly database: DatabaseService,
    private readonly sheets: MarksSheetRepository,
    private readonly scope: ScopeService,
    private readonly years: AcademicYearDirectory,
    private readonly subjects: SubjectDirectory,
    private readonly sections: SectionDirectory,
    private readonly staff: StaffDirectory,
    private readonly people: PersonDirectory,
  ) {}

  async list(
    principal: Principal,
    query: ListMarksSheetsQueryDto,
  ): Promise<ApiResult<MarksSheetSummary[]>> {
    const context = await this.scope.requireInstitution(principal, query.institutionId);
    const found = await this.database.transaction(context.tenant, async (tx) => {
      const yearId = await this.years.yearToRead(tx, context.institutionId, query.academicYearId);
      const rows = await this.sheets.list(tx, {
        academicYearId: yearId,
        sheetStatus: query.status ?? SheetStatus.Submitted,
        examId: query.examId,
      });
      const staffIds = rows.flatMap((row) =>
        row.entered_by_staff_member_id === null ? [] : [row.entered_by_staff_member_id],
      );
      return {
        rows,
        names: {
          subjects: await this.subjects.names(tx, [...new Set(rows.map((row) => row.subject_id))]),
          sections: await this.sections.names(tx, [...new Set(rows.map((row) => row.section_id))]),
          staff: await this.staff.names(tx, [...new Set(staffIds)]),
        },
      };
    });
    const people = await this.people.describe(found.rows.map((row) => row.submitted_by));
    return ApiResult.list(
      found.rows.map((row) => marksSheetSummary(row, found.names, people)),
      null,
    );
  }
}
