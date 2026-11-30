import { Body, Controller, Get, Param, Post, Put, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Principal } from '../../common/auth/access-token-verifier.js';
import { CurrentPrincipal } from '../../common/auth/current-principal.decorator.js';
import { Policy } from '../../common/auth/policy.decorator.js';
import { RoleCode } from '../../common/auth/roles.js';
import { ApiResult } from '../../common/http/api-result.js';
import { UuidParamPipe } from '../../common/http/uuid-param.pipe.js';
import { VersionedNonBlankReasonDto } from '../../common/validation/reason.dto.js';
import { VersionDto } from '../../common/validation/version.dto.js';
import { MarksSheetListService } from './marks-sheet-list.service.js';
import {
  ListMarksSheetsQueryDto,
  SaveMarksSheetDto,
  SaveStudentMarksDto,
} from './marks-sheet.dto.js';
import type {
  MarksSheetResource,
  MarksSheetSummary,
  StudentMarksResource,
} from './marks-sheet.resource.js';
import { MarksSheetService } from './marks-sheet.service.js';

const ADMINS = [RoleCode.SocietyOwner, RoleCode.InstitutionAdmin];
const OWNERS = [RoleCode.SocietyOwner];
const MARKERS = [...ADMINS, RoleCode.TeacherStaff];

/** EXM-11 to EXM-13 and EXM-15 to EXM-18 (API design 10.14 and 10.15): the marks of a paper (PRD 7.11 steps 5 and 6). */
@ApiTags('Exams')
@Controller()
export class MarksSheetController {
  constructor(
    private readonly sheets: MarksSheetService,
    private readonly list: MarksSheetListService,
  ) {}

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

  @Policy({
    roles: MARKERS,
    scope: 'institution',
    operationId: 'EXM-13',
    rule: 'Submits a Draft marks sheet for checking once every student on the paper’s roll has marks or is Absent (422 MARKS_INCOMPLETE with how many are missing, MARKS_ABOVE_MAX when the paper’s maximum was lowered under a mark); versioned (409 VERSION_CONFLICT), 409 INVALID_STATE for a sheet that is not Draft; a teacher only on the paper they teach (403 NOT_ASSIGNED); audited, and the Institution’s admins are told',
  })
  @Post('marks-sheets/:sheetId/submit')
  submit(
    @CurrentPrincipal() principal: Principal,
    @Param('sheetId', UuidParamPipe) sheetId: string,
    @Body() body: VersionDto,
  ): Promise<MarksSheetResource> {
    return this.sheets.submit(principal, sheetId, body);
  }

  @Policy({
    roles: ADMINS,
    scope: 'institution',
    operationId: 'EXM-17',
    rule: 'The marks sheets of an Institution’s academic year in one state (Submitted, “to verify”, when none is named; Draft or Locked), optionally of one exam, the longest-waiting first; the year named or its current year (422 CURRENT_YEAR_REQUIRED when it has none)',
  })
  @Get('marks-sheets')
  listSheets(
    @CurrentPrincipal() principal: Principal,
    @Query() query: ListMarksSheetsQueryDto,
  ): Promise<ApiResult<MarksSheetSummary[]>> {
    return this.list.list(principal, query);
  }

  @Policy({
    roles: ADMINS,
    scope: 'institution',
    operationId: 'EXM-25',
    rule: 'One marks sheet by its ID, in any state, as a list shows it with its paper (a notice about a sheet names it by ID); an Owner or an Admin of its Institution; 404 for a sheet out of reach or whose paper or exam is removed',
  })
  @Get('marks-sheets/:sheetId')
  sheet(
    @CurrentPrincipal() principal: Principal,
    @Param('sheetId', UuidParamPipe) sheetId: string,
  ): Promise<MarksSheetSummary> {
    return this.list.one(principal, sheetId);
  }

  @Policy({
    roles: ADMINS,
    scope: 'institution',
    operationId: 'EXM-15',
    rule: 'Locks a Submitted marks sheet, which makes it final; the admin who locks it is “Verified By”; versioned (409 VERSION_CONFLICT), 409 INVALID_STATE for a sheet that is not Submitted; audited',
  })
  @Post('marks-sheets/:sheetId/lock')
  lock(
    @CurrentPrincipal() principal: Principal,
    @Param('sheetId', UuidParamPipe) sheetId: string,
    @Body() body: VersionDto,
  ): Promise<MarksSheetResource> {
    return this.sheets.lock(principal, sheetId, body);
  }

  @Policy({
    roles: ADMINS,
    scope: 'institution',
    operationId: 'EXM-16',
    rule: 'Cancels a Draft or Submitted marks sheet with a reason (1 to 500 characters); its lines stay and the paper is free for a new Draft; versioned (409 VERSION_CONFLICT), 409 INVALID_STATE for a Locked or already Cancelled sheet; audited with the reason',
  })
  @Post('marks-sheets/:sheetId/cancel')
  cancel(
    @CurrentPrincipal() principal: Principal,
    @Param('sheetId', UuidParamPipe) sheetId: string,
    @Body() body: VersionedNonBlankReasonDto,
  ): Promise<MarksSheetResource> {
    return this.sheets.cancel(principal, sheetId, body);
  }

  @Policy({
    roles: OWNERS,
    scope: 'institution',
    operationId: 'EXM-24',
    rule: 'Unlocks a Locked marks sheet back to Submitted with a reason (1 to 500 characters), to fix a mistake found after verification; a Society Owner only (403 for anyone else); versioned (409 VERSION_CONFLICT), 409 INVALID_STATE for a sheet that is not Locked, 409 RESULT_PUBLISHED while the section’s result of the exam is published (withdraw it first); the verifier’s stamps are cleared; audited with the reason',
  })
  @Post('marks-sheets/:sheetId/unlock')
  unlock(
    @CurrentPrincipal() principal: Principal,
    @Param('sheetId', UuidParamPipe) sheetId: string,
    @Body() body: VersionedNonBlankReasonDto,
  ): Promise<MarksSheetResource> {
    return this.sheets.unlock(principal, sheetId, body);
  }

  @Policy({
    roles: MARKERS,
    scope: 'institution',
    operationId: 'EXM-18',
    rule: 'Saves one student’s marks on papers of an exam, each as that student’s line on the paper’s live sheet (a Draft is created for a paper with none) while the sheet is Draft or Submitted, all or none; an Owner or an Admin of the Institution, or a teacher on the papers they teach at their home Institution (403 NOT_ASSIGNED); 400 for a paper named twice or marks that disagree with Absent; 404 for a paper that is not an active paper of the exam; 422 STUDENT_NOT_IN_SECTION and MARKS_ABOVE_MAX; 409 SHEET_NOT_EDITABLE for a Locked sheet; a Submitted sheet that changes tells the admins',
  })
  @Put('exams/:examId/students/:studentId/marks')
  saveStudentMarks(
    @CurrentPrincipal() principal: Principal,
    @Param('examId', UuidParamPipe) examId: string,
    @Param('studentId', UuidParamPipe) studentId: string,
    @Body() body: SaveStudentMarksDto,
  ): Promise<StudentMarksResource> {
    return this.sheets.saveStudent(principal, examId, studentId, body);
  }
}
