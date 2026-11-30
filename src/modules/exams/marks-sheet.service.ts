import { Injectable } from '@nestjs/common';
import type { Principal } from '../../common/auth/access-token-verifier.js';
import { RoleCode } from '../../common/auth/roles.js';
import { AppException } from '../../common/http/app-exception.js';
import { authorIdsOf } from '../../common/http/author-stamps.js';
import { ErrorCode } from '../../common/http/error-codes.js';
import { Clock } from '../../common/time/clock.js';
import type { VersionedNonBlankReasonDto } from '../../common/validation/reason.dto.js';
import type { VersionDto } from '../../common/validation/version.dto.js';
import { requireVersion } from '../../common/http/require-version.js';
import { AuditService, type AuditValues } from '../../platform/audit/index.js';
import {
  DatabaseService,
  insertStamp,
  updateStamp,
  type Tx,
} from '../../platform/database/index.js';
import { PersonDirectory } from '../../platform/identity/index.js';
import { ScopeService, type InstitutionContext } from '../../platform/tenancy/index.js';
import { StaffDirectory } from '../academic-setup/index.js';
import { ExamPeople, type ExamStudent } from './exam-people.js';
import { ExamPaperRepository, type ExamPaperRow } from './exam-paper.repository.js';
import { ExamPaperService } from './exam-paper.service.js';
import { ExamRepository, type ExamRow } from './exam.repository.js';
import { ResultPublicationRepository } from './result-publication.repository.js';
import { decimalOf } from './grade-band.rules.js';
import type { SaveMarksSheetDto, SaveStudentMarksDto } from './marks-sheet.dto.js';
import {
  MarksSheetRepository,
  type MarksLineRow,
  type MarksSheetRow,
  type NewMarksLine,
} from './marks-sheet.repository.js';
import { MarksSheetNotifier } from './marks-sheet.notifier.js';
import {
  marksSheetResource,
  type MarksSheetResource,
  type StudentMarksResource,
} from './marks-sheet.resource.js';
import {
  requireComplete,
  requireLineShape,
  requireOnRoll,
  requireOnRolls,
  requireStudentMarksShape,
  requireWithinMax,
  requireWithinMaxima,
  sameLine,
  sameLines,
  SheetStatus,
  type SheetLine,
  type StudentMark,
} from './marks-sheet.rules.js';

/** A marks sheet as a read answers it, and whether this save created it (201) or changed it (200). */
export interface SavedSheet {
  sheet: MarksSheetResource;
  created: boolean;
}

/** A stored line as the rules see it. */
function lineOf(row: MarksLineRow): SheetLine {
  return {
    studentEnrolmentId: row.student_enrolment_id,
    isAbsent: row.is_absent,
    obtainedMarks: decimalOf(row.obtained_marks),
    remarks: row.remarks,
  };
}

/** What the audit log keeps of a sheet's lines, one entry per student. */
function auditLines(lines: readonly SheetLine[]): AuditValues[] {
  return lines.map((line) => ({
    student_enrolment_id: line.studentEnrolmentId,
    is_absent: line.isAbsent,
    obtained_marks: line.obtainedMarks,
    remarks: line.remarks,
  }));
}

/**
 * EXM-11 and EXM-12 (API design 10.14): the marks sheet of a paper and its roll. A Society Owner and an Institution
 * Admin of the Institution, and the paper's subject teacher at their home Institution, read and save it while it is
 * Draft or Submitted; a Locked or Cancelled sheet never changes (D4).
 */
@Injectable()
export class MarksSheetService {
  constructor(
    private readonly database: DatabaseService,
    private readonly papers: ExamPaperRepository,
    private readonly sheets: MarksSheetRepository,
    private readonly paperService: ExamPaperService,
    private readonly examPeople: ExamPeople,
    private readonly exams: ExamRepository,
    private readonly publications: ResultPublicationRepository,
    private readonly scope: ScopeService,
    private readonly notifier: MarksSheetNotifier,
    private readonly clock: Clock,
    private readonly staff: StaffDirectory,
    private readonly people: PersonDirectory,
    private readonly audit: AuditService,
  ) {}

  /**
   * EXM-11: the paper's live sheet with its roll, the students placed in the section on the paper's day. Before the
   * first save the sheet is `null` and every student is still to be marked; a Cancelled sheet is not the live one.
   */
  async read(principal: Principal, paperId: string): Promise<MarksSheetResource> {
    const context = await this.paperService.contextOfPaper(principal, paperId);
    const found = await this.database.transaction(context.tenant, async (tx) => {
      const paper = await this.activePaper(tx, paperId);
      await this.requireMarker(tx, principal, paper);
      const sheet = await this.sheets.findLive(tx, paperId);
      return this.shown(tx, paper, sheet);
    });
    return this.resource(found);
  }

  /**
   * EXM-12: makes the sheet's lines exactly the ones sent, creating the Draft on the first save (no `version`) and
   * replacing the lines while the sheet is Draft or Submitted. 400 for a student named twice or marks that disagree with
   * Absent; 403 `NOT_ASSIGNED` for a teacher who is not the paper's; 409 `VERSION_CONFLICT` (also a first save when a
   * sheet exists), `SHEET_NOT_EDITABLE` (Locked, or Cancelled since the client read it); 422 `STUDENT_NOT_IN_SECTION` and
   * `MARKS_ABOVE_MAX`, and `MARKS_INCOMPLETE` for a correction of a Submitted sheet that leaves a student of the roll
   * out. A save that changes nothing writes nothing.
   */
  async save(principal: Principal, paperId: string, body: SaveMarksSheetDto): Promise<SavedSheet> {
    const wanted: SheetLine[] = body.lines.map((line) => ({
      studentEnrolmentId: line.studentEnrolmentId,
      isAbsent: line.isAbsent,
      obtainedMarks: line.obtainedMarks,
      remarks: line.remarks ?? null,
    }));
    requireLineShape(wanted);
    const context = await this.paperService.contextOfPaper(principal, paperId);
    const saved = await this.database.transaction(context.tenant, async (tx) => {
      // Held, so that two saves, a change of the paper and the paper's removal take turns.
      const paper = await this.activePaper(tx, paperId, true);
      await this.requireMarker(tx, principal, paper);
      const current = await this.sheets.findLive(tx, paperId, true);
      this.requireSavable(current, body.version);
      const roster = await this.examPeople.placedOn(tx, paper.section_id, paper.exam_date);
      requireOnRoll(wanted, new Set(roster.map((student) => student.studentEnrolmentId)));
      requireWithinMax(wanted, paper.max_marks);
      // A Submitted sheet is complete, and a correction leaves it so.
      if (current?.sheet_status === SheetStatus.Submitted) {
        requireComplete(
          roster.map((student) => student.studentEnrolmentId),
          wanted,
        );
      }
      const { sheet, created } = current
        ? { sheet: await this.change(tx, principal, paper, current, wanted), created: false }
        : { sheet: await this.create(tx, principal, paper, wanted), created: true };
      return { found: await this.shown(tx, paper, sheet, roster), created };
    });
    return { sheet: await this.resource(saved.found), created: saved.created };
  }

  /**
   * EXM-18: one student's marks on the papers of an exam, each saved as that student's line on the paper's live sheet
   * (the Draft is created when the paper has none, as a first save does), while the sheet is Draft or Submitted, all
   * or none. Only the student's line is written, so nothing of another student changes. 404 for an exam out of reach
   * or a paper that is not an active paper of it; 403 `NOT_ASSIGNED` for a teacher on any paper but their own; 422
   * `STUDENT_NOT_IN_SECTION` for a paper whose roll that day does not hold the student and `MARKS_ABOVE_MAX`; 409
   * `SHEET_NOT_EDITABLE` for a Locked sheet. A Submitted sheet that changes tells the admins, as EXM-12 does.
   */
  async saveStudent(
    principal: Principal,
    examId: string,
    studentId: string,
    body: SaveStudentMarksDto,
  ): Promise<StudentMarksResource> {
    const wanted: StudentMark[] = body.marks.map((mark) => ({
      examPaperId: mark.examPaperId,
      isAbsent: mark.isAbsent,
      obtainedMarks: mark.obtainedMarks,
      remarks: mark.remarks,
    }));
    requireStudentMarksShape(wanted);
    const context = await this.paperService.contextOfExam(principal, examId);
    const marks = await this.database.transaction(context.tenant, async (tx) => {
      // The papers in one order, whoever asks, so that two requests never wait on each other.
      const papers = new Map<string, ExamPaperRow>();
      for (const id of wanted.map((mark) => mark.examPaperId).toSorted()) {
        const paper = await this.activePaper(tx, id, true);
        if (paper.exam_id !== examId) throw AppException.notFound();
        await this.requireMarker(tx, principal, paper);
        papers.set(id, paper);
      }
      const enrolments = new Map<string, string>();
      for (const [id, paper] of papers) {
        const roster = await this.examPeople.placedOn(tx, paper.section_id, paper.exam_date);
        const placed = roster.find((student) => student.studentId === studentId);
        if (placed) enrolments.set(id, placed.studentEnrolmentId);
      }
      requireOnRolls(wanted, new Set(enrolments.keys()));
      requireWithinMaxima(wanted, new Map([...papers].map(([id, paper]) => [id, paper.max_marks])));
      const saved: StudentMarksResource['marks'] = [];
      for (const mark of wanted) {
        const paper = papers.get(mark.examPaperId)!;
        const { sheet, line } = await this.saveOneLine(tx, principal, paper, {
          studentEnrolmentId: enrolments.get(mark.examPaperId)!,
          isAbsent: mark.isAbsent,
          obtainedMarks: mark.obtainedMarks,
          remarks: mark.remarks,
        });
        saved.push({
          examPaperId: paper.id,
          marksSheet: { id: sheet.id, version: sheet.version, sheetStatus: sheet.sheet_status },
          isAbsent: line.isAbsent,
          obtainedMarks: line.obtainedMarks,
          remarks: line.remarks,
        });
      }
      return saved;
    });
    return { examId, studentId, marks };
  }

  /**
   * One line of a student on the paper's live sheet: the Draft is created for a paper with none, a Locked sheet never
   * changes. A line that leaves `remarks` out keeps the remark the student's line holds, and `null` clears it; the line
   * as saved comes back with the sheet.
   */
  private async saveOneLine(
    tx: Tx,
    principal: Principal,
    paper: ExamPaperRow,
    asked: Omit<SheetLine, 'remarks'> & { remarks?: string | null },
  ): Promise<{ sheet: MarksSheetRow; line: SheetLine }> {
    const current = await this.sheets.findLive(tx, paper.id, true);
    if (!current) {
      const line = { ...asked, remarks: asked.remarks ?? null };
      return { sheet: await this.create(tx, principal, paper, [line]), line };
    }
    if (current.sheet_status === SheetStatus.Locked) {
      throw AppException.conflict(ErrorCode.SHEET_NOT_EDITABLE);
    }
    const stored = (await this.sheets.linesOf(tx, current.id)).map(lineOf);
    const held = stored.find((other) => other.studentEnrolmentId === asked.studentEnrolmentId);
    const line = {
      ...asked,
      remarks: asked.remarks === undefined ? (held?.remarks ?? null) : asked.remarks,
    };
    const wanted = [
      ...stored.filter((other) => other.studentEnrolmentId !== asked.studentEnrolmentId),
      line,
    ];
    return { sheet: await this.change(tx, principal, paper, current, wanted), line };
  }

  /**
   * EXM-13: Draft to Submitted, once every student on the paper's roll has marks or is Absent (422 `MARKS_INCOMPLETE`,
   * with how many are missing). 409 `VERSION_CONFLICT` for a stale version, `INVALID_STATE` for a sheet that is not
   * Draft; 403 `NOT_ASSIGNED` for a teacher who is not the paper's. Audited `marks_sheet.submitted`, and the Society's
   * Owners and the Institution's Admins are told in the same transaction.
   */
  async submit(
    principal: Principal,
    sheetId: string,
    body: VersionDto,
  ): Promise<MarksSheetResource> {
    return this.moved(principal, sheetId, body.version, {}, async (tx, paper, current) => {
      if (current.sheet_status !== SheetStatus.Draft) {
        throw AppException.conflict(ErrorCode.INVALID_STATE);
      }
      const roster = await this.requireReady(tx, paper, current);
      const updated = await this.sheets.update(tx, current.id, {
        sheet_status: SheetStatus.Submitted,
        submitted_at: this.clock.now(),
        submitted_by: principal.personId,
        ...updateStamp(principal.personId),
      });
      await this.record(tx, 'marks_sheet.submitted', updated, this.stepOf(current, updated));
      await this.notifier.tell(
        tx,
        'submitted',
        updated,
        paper,
        await this.examOf(tx, paper),
        principal.personId,
      );
      return this.shown(tx, paper, updated, roster);
    });
  }

  /**
   * EXM-15: Submitted to Locked, which makes the sheet final; the admin who locks it is "Verified By". 409
   * `VERSION_CONFLICT` for a stale version and `INVALID_STATE` for a sheet that is not Submitted (a Draft is not yet
   * checked, a Locked one already is); 422 `MARKS_INCOMPLETE` and `MARKS_ABOVE_MAX` when the lines are not what Submit
   * asks for, since the sheet is final from here. Audited `marks_sheet.locked`.
   */
  async lock(principal: Principal, sheetId: string, body: VersionDto): Promise<MarksSheetResource> {
    return this.moved(principal, sheetId, body.version, {}, async (tx, paper, current) => {
      if (current.sheet_status !== SheetStatus.Submitted) {
        throw AppException.conflict(ErrorCode.INVALID_STATE);
      }
      await this.requireReady(tx, paper, current);
      const updated = await this.sheets.update(tx, current.id, {
        sheet_status: SheetStatus.Locked,
        locked_at: this.clock.now(),
        locked_by: principal.personId,
        ...updateStamp(principal.personId),
      });
      await this.record(tx, 'marks_sheet.locked', updated, this.stepOf(current, updated));
      return this.shown(tx, paper, updated);
    });
  }

  /**
   * EXM-16: Draft or Submitted to Cancelled, with the reason; the sheet keeps its lines and the paper is free for a new
   * Draft. 409 `VERSION_CONFLICT` for a stale version and `INVALID_STATE` for a sheet that is Locked (final) or already
   * Cancelled. Audited `marks_sheet.cancelled` with the reason.
   */
  async cancel(
    principal: Principal,
    sheetId: string,
    body: VersionedNonBlankReasonDto,
  ): Promise<MarksSheetResource> {
    return this.moved(principal, sheetId, body.version, {}, async (tx, paper, current) => {
      if (
        current.sheet_status !== SheetStatus.Draft &&
        current.sheet_status !== SheetStatus.Submitted
      ) {
        throw AppException.conflict(ErrorCode.INVALID_STATE);
      }
      const updated = await this.sheets.update(tx, current.id, {
        sheet_status: SheetStatus.Cancelled,
        cancelled_at: this.clock.now(),
        cancelled_by: principal.personId,
        cancel_reason: body.reason,
        ...updateStamp(principal.personId),
      });
      const step = this.stepOf(current, updated);
      await this.record(tx, 'marks_sheet.cancelled', updated, {
        before: step.before,
        after: { ...step.after, cancel_reason: body.reason },
      });
      return this.shown(tx, paper, updated);
    });
  }

  /**
   * EXM-24: Locked back to Submitted, for a Society Owner who found a mistake after the sheet was verified; the
   * verifier's stamps are cleared, since the sheet is no longer verified, and the sheet must be locked again. 409
   * `VERSION_CONFLICT` for a stale version, `INVALID_STATE` for a sheet that is not Locked, and `RESULT_PUBLISHED`
   * while the section's result of the exam is published, so the frozen result never disagrees with the marks. The exam
   * is held as publishing holds it, so a publication and an unlock at once have one winner. Audited
   * `marks_sheet.unlocked` with the reason.
   */
  async unlock(
    principal: Principal,
    sheetId: string,
    body: VersionedNonBlankReasonDto,
  ): Promise<MarksSheetResource> {
    // The exam is held first, as a change of the paper holds it (EXM-07, EXM-08), so the two never wait on each other.
    return this.moved(
      principal,
      sheetId,
      body.version,
      { holdExam: true },
      async (tx, paper, current) => {
        if (current.sheet_status !== SheetStatus.Locked) {
          throw AppException.conflict(ErrorCode.INVALID_STATE);
        }
        if (await this.publications.findLive(tx, paper.exam_id, paper.section_id)) {
          throw AppException.conflict(ErrorCode.RESULT_PUBLISHED);
        }
        const updated = await this.sheets.update(tx, current.id, {
          sheet_status: SheetStatus.Submitted,
          locked_at: null,
          locked_by: null,
          ...updateStamp(principal.personId),
        });
        const step = this.stepOf(current, updated);
        await this.record(tx, 'marks_sheet.unlocked', updated, {
          before: { ...step.before, locked_by: current.locked_by },
          after: { ...step.after, unlock_reason: body.reason },
        });
        return this.shown(tx, paper, updated);
      },
    );
  }

  /**
   * A step in a sheet's life, named by the sheet's ID alone: the paper is held first, then the sheet, as a save takes
   * them (the exam before both when the step is one that publishing also holds it for, DDD 13.3), and a stale `version`
   * is refused before the step looks at the state.
   */
  private async moved(
    principal: Principal,
    sheetId: string,
    version: number,
    options: { holdExam?: boolean },
    step: (tx: Tx, paper: ExamPaperRow, current: MarksSheetRow) => Promise<ShownSheet>,
  ): Promise<MarksSheetResource> {
    const context = await this.contextOfSheet(principal, sheetId);
    const found = await this.database.transaction(context.tenant, async (tx) => {
      const unlocked = await this.sheets.find(tx, sheetId);
      if (!unlocked) throw AppException.notFound();
      if (options.holdExam) {
        const unheld = await this.activePaper(tx, unlocked.exam_paper_id);
        await this.exams.find(tx, unheld.exam_id, true);
      }
      const paper = await this.activePaper(tx, unlocked.exam_paper_id, true);
      await this.requireMarker(tx, principal, paper);
      const current = await this.sheets.find(tx, sheetId, true);
      if (!current) throw AppException.notFound();
      requireVersion(current, version);
      return step(tx, paper, current);
    });
    return this.resource(found);
  }

  /**
   * What a sheet must be to go in for checking and to be made final (DDD 9.7): every student on the paper's roll has
   * marks or is Absent (422 `MARKS_INCOMPLETE`), and no mark is above the paper's maximum (422 `MARKS_ABOVE_MAX`).
   * Answers the roll it checked.
   */
  private async requireReady(
    tx: Tx,
    paper: ExamPaperRow,
    sheet: MarksSheetRow,
  ): Promise<ExamStudent[]> {
    const roster = await this.examPeople.placedOn(tx, paper.section_id, paper.exam_date);
    const lines = (await this.sheets.linesOf(tx, sheet.id)).map(lineOf);
    requireComplete(
      roster.map((student) => student.studentEnrolmentId),
      lines,
    );
    requireWithinMax(lines, paper.max_marks);
    return roster;
  }

  /** What the audit log keeps of a step: the paper and the state before and after. */
  private stepOf(
    before: MarksSheetRow,
    after: MarksSheetRow,
  ): { before: AuditValues; after: AuditValues } {
    return {
      before: { exam_paper_id: before.exam_paper_id, sheet_status: before.sheet_status },
      after: { exam_paper_id: after.exam_paper_id, sheet_status: after.sheet_status },
    };
  }

  /** Whether a save may go ahead: the version it names is the sheet's, and a Locked sheet is final. */
  private requireSavable(current: MarksSheetRow | undefined, version: number | undefined): void {
    if (!current) {
      if (version !== undefined) throw AppException.conflict(ErrorCode.SHEET_NOT_EDITABLE);
      return;
    }
    if (version === undefined) throw AppException.versionConflict(current.version);
    requireVersion(current, version);
    if (current.sheet_status === SheetStatus.Locked) {
      throw AppException.conflict(ErrorCode.SHEET_NOT_EDITABLE);
    }
  }

  /** The first save: the Draft with its lines. */
  private async create(
    tx: Tx,
    principal: Principal,
    paper: ExamPaperRow,
    wanted: readonly SheetLine[],
  ): Promise<MarksSheetRow> {
    const entered = await this.staff.ownRecord(tx, principal.personId);
    const sheet = await this.sheets.insert(tx, {
      society_id: paper.society_id,
      institution_id: paper.institution_id,
      academic_year_id: paper.academic_year_id,
      exam_paper_id: paper.id,
      entered_by_staff_member_id:
        entered?.homeInstitutionId === paper.institution_id ? entered.staffMemberId : null,
      ...insertStamp(principal.personId),
    });
    await this.sheets.saveLines(
      tx,
      wanted.map((line) => this.newLine(sheet, line, principal.personId)),
      principal.personId,
    );
    await this.record(tx, 'marks_sheet.created', sheet, { after: this.auditView(sheet, wanted) });
    return sheet;
  }

  /** A later save: only the lines that differ are written, so that the stamps of the others stay true. */
  private async change(
    tx: Tx,
    principal: Principal,
    paper: ExamPaperRow,
    current: MarksSheetRow,
    wanted: readonly SheetLine[],
  ): Promise<MarksSheetRow> {
    const stored = (await this.sheets.linesOf(tx, current.id)).map(lineOf);
    if (sameLines(stored, wanted)) return current;
    const storedOf = new Map(stored.map((line) => [line.studentEnrolmentId, line]));
    const named = new Set(wanted.map((line) => line.studentEnrolmentId));
    const changed = wanted.filter((line) => {
      const was = storedOf.get(line.studentEnrolmentId);
      return was === undefined || !sameLine(was, line);
    });
    await this.sheets.removeLines(
      tx,
      current.id,
      stored.map((line) => line.studentEnrolmentId).filter((id) => !named.has(id)),
    );
    await this.sheets.saveLines(
      tx,
      changed.map((line) => this.newLine(current, line, principal.personId)),
      principal.personId,
    );
    const sheet = await this.sheets.update(tx, current.id, updateStamp(principal.personId));
    await this.record(tx, 'marks_sheet.updated', sheet, {
      before: this.auditView(current, stored),
      after: this.auditView(sheet, wanted),
    });
    if (current.sheet_status === SheetStatus.Submitted) {
      await this.notifier.tell(
        tx,
        'changed',
        sheet,
        paper,
        await this.examOf(tx, paper),
        principal.personId,
      );
    }
    return sheet;
  }

  private newLine(sheet: MarksSheetRow, line: SheetLine, by: string): NewMarksLine {
    return {
      marks_sheet_id: sheet.id,
      student_enrolment_id: line.studentEnrolmentId,
      society_id: sheet.society_id,
      institution_id: sheet.institution_id,
      obtained_marks: line.obtainedMarks,
      is_absent: line.isAbsent,
      remarks: line.remarks,
      ...insertStamp(by),
    };
  }

  /** What a read and a save answer with: the sheet, its lines and the roll. */
  private async shown(
    tx: Tx,
    paper: ExamPaperRow,
    sheet: MarksSheetRow | undefined,
    roll?: ExamStudent[],
  ): Promise<ShownSheet> {
    const lines = sheet ? await this.sheets.linesOf(tx, sheet.id) : [];
    const roster = roll ?? (await this.examPeople.placedOn(tx, paper.section_id, paper.exam_date));
    const staffIds = sheet?.entered_by_staff_member_id ? [sheet.entered_by_staff_member_id] : [];
    return { paper, sheet, lines, roster, staff: await this.staff.names(tx, staffIds) };
  }

  private async resource(found: ShownSheet): Promise<MarksSheetResource> {
    const stamped = [...found.lines, ...(found.sheet ? [found.sheet] : [])];
    const people = await this.people.describe([
      ...authorIdsOf(stamped),
      found.sheet?.submitted_by ?? null,
      found.sheet?.locked_by ?? null,
      found.sheet?.cancelled_by ?? null,
    ]);
    return marksSheetResource(
      found.paper,
      found.sheet,
      found.lines,
      found.roster,
      found.staff,
      people,
    );
  }

  /** The exam of a paper, which a live sheet's paper always has. */
  private async examOf(tx: Tx, paper: ExamPaperRow): Promise<ExamRow> {
    const exam = await this.exams.find(tx, paper.exam_id);
    if (!exam) throw AppException.notFound();
    return exam;
  }

  /** The Institution of a sheet named by its ID alone, which the caller must reach (404 otherwise). */
  private async contextOfSheet(principal: Principal, sheetId: string): Promise<InstitutionContext> {
    const { tenant } = await this.scope.forPrincipal(principal);
    const found = await this.database.transaction(tenant, (tx) => this.sheets.find(tx, sheetId));
    if (!found) throw AppException.notFound();
    return this.scope.requireInstitution(principal, found.institution_id);
  }

  /** The paper, active (404 otherwise), `forUpdate` when it is to be held. */
  private async activePaper(tx: Tx, paperId: string, lock = false): Promise<ExamPaperRow> {
    const paper = await this.papers.find(tx, paperId, lock);
    if (!paper || paper.status === 0) throw AppException.notFound();
    return paper;
  }

  /**
   * A teacher or staff member marks only the paper they teach, and only at their home Institution (403 `NOT_ASSIGNED`;
   * an extra Institution is view-only, PRD 4); an Owner or an Admin marks any paper they reach.
   */
  private async requireMarker(tx: Tx, principal: Principal, paper: ExamPaperRow): Promise<void> {
    if (principal.roleCode !== RoleCode.TeacherStaff) return;
    const own = await this.staff.ownRecord(tx, principal.personId);
    if (
      !own ||
      own.homeInstitutionId !== paper.institution_id ||
      own.staffMemberId !== paper.subject_teacher_staff_member_id
    ) {
      throw AppException.forbidden(ErrorCode.NOT_ASSIGNED);
    }
  }

  private auditView(sheet: MarksSheetRow, lines: readonly SheetLine[]): AuditValues {
    return {
      exam_paper_id: sheet.exam_paper_id,
      sheet_status: sheet.sheet_status,
      lines: auditLines(lines),
    };
  }

  private record(
    tx: Tx,
    action: string,
    sheet: MarksSheetRow,
    values: { before?: AuditValues; after?: AuditValues },
  ): Promise<string> {
    return this.audit.record(tx, {
      action,
      institutionId: sheet.institution_id,
      societyId: sheet.society_id,
      entityType: 'marks_sheet',
      entityId: sheet.id,
      ...values,
    });
  }
}

/** What a transaction read of a sheet, to turn into the answer once the names are known. */
interface ShownSheet {
  paper: ExamPaperRow;
  sheet: MarksSheetRow | undefined;
  lines: MarksLineRow[];
  roster: ExamStudent[];
  staff: Map<string, string>;
}
