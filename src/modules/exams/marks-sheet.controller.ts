import { Body, Controller, Get, Param, Put } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Principal } from '../../common/auth/access-token-verifier.js';
import { CurrentPrincipal } from '../../common/auth/current-principal.decorator.js';
import { Policy } from '../../common/auth/policy.decorator.js';
import { RoleCode } from '../../common/auth/roles.js';
import { ApiResult } from '../../common/http/api-result.js';
import { UuidParamPipe } from '../../common/http/uuid-param.pipe.js';
import { SaveMarksSheetDto } from './marks-sheet.dto.js';
import type { MarksSheetResource } from './marks-sheet.resource.js';
import { MarksSheetService } from './marks-sheet.service.js';

const MARKERS = [RoleCode.SocietyOwner, RoleCode.InstitutionAdmin, RoleCode.TeacherStaff];

/** EXM-11 and EXM-12 (API design 10.14): the marks of a paper (PRD 7.11 step 5). */
@ApiTags('Exams')
@Controller()
export class MarksSheetController {
  constructor(private readonly sheets: MarksSheetService) {}

  @Policy({
    roles: MARKERS,
    scope: 'institution',
    operationId: 'EXM-11',
    rule: 'The paper’s live marks sheet with its roll, the students placed in the section on the paper’s day by roll number (`sheet` is null before the first save); an Owner or an Admin of the Institution, or the paper’s subject teacher at their home Institution (403 NOT_ASSIGNED for any other teacher or staff member); 404 for a removed paper',
  })
  @Get('exam-papers/:paperId/marks-sheet')
  read(
    @CurrentPrincipal() principal: Principal,
    @Param('paperId', UuidParamPipe) paperId: string,
  ): Promise<MarksSheetResource> {
    return this.sheets.read(principal, paperId);
  }

  @Policy({
    roles: MARKERS,
    scope: 'institution',
    operationId: 'EXM-12',
    rule: 'Saves a paper’s marks: the first save (no `version`) creates the Draft, a later one replaces the lines while the sheet is Draft or Submitted; versioned (409 VERSION_CONFLICT first, then SHEET_NOT_EDITABLE for a Locked or Cancelled sheet); 400 for a student named twice or marks that disagree with Absent; 422 STUDENT_NOT_IN_SECTION and MARKS_ABOVE_MAX; a teacher only on the paper they teach at their home Institution (403 NOT_ASSIGNED); a save that changes nothing writes nothing; audited with before and after',
  })
  @Put('exam-papers/:paperId/marks-sheet')
  async save(
    @CurrentPrincipal() principal: Principal,
    @Param('paperId', UuidParamPipe) paperId: string,
    @Body() body: SaveMarksSheetDto,
  ): Promise<ApiResult<MarksSheetResource> | MarksSheetResource> {
    const saved = await this.sheets.save(principal, paperId, body);
    return saved.created ? ApiResult.created(saved.sheet) : saved.sheet;
  }
}
