import { HttpStatus } from '@nestjs/common';
import { AppException } from '../../common/http/app-exception.js';
import { ErrorCode, FieldErrorCode } from '../../common/http/error-codes.js';
import type { FieldError } from '../../common/http/field-error.type.js';
import { fieldError } from '../../common/validation/field-error.js';

/** The most lines one save carries: a section of the roll (API design 10.14). */
export const MAX_SHEET_LINES = 200;

/** A marks sheet's life (DDD 9.7). */
export const SheetStatus = { Cancelled: 0, Draft: 1, Submitted: 2, Locked: 3 } as const;

/** One student's mark as a save names it. `obtainedMarks` is `null` for an absent student. */
export interface SheetLine {
  studentEnrolmentId: string;
  isAbsent: boolean;
  obtainedMarks: number | null;
  remarks: string | null;
}

const at = (index: number, field: string): string => `lines[${index.toString()}].${field}`;

/**
 * What no single line can say (API design 10.14, DDD 9.7): a student appears once, an absent student has no marks and a
 * student who is not absent has some. The second appearance of a student is 400 `DUPLICATE` on `studentEnrolmentId`; the other
 * two are 400 `INVALID_VALUE` on `obtainedMarks`.
 */
export function requireLineShape(lines: readonly SheetLine[]): void {
  const seen = new Set<string>();
  const errors: FieldError[] = [];
  lines.forEach((line, index) => {
    if (seen.has(line.studentEnrolmentId)) {
      errors.push(fieldError(at(index, 'studentEnrolmentId'), ErrorCode.DUPLICATE));
    }
    seen.add(line.studentEnrolmentId);
    if (line.isAbsent !== (line.obtainedMarks === null)) {
      errors.push(fieldError(at(index, 'obtainedMarks'), FieldErrorCode.INVALID_VALUE));
    }
  });
  if (errors.length > 0) throw AppException.validation(errors);
}

/** Every student named is on the paper's roll that day (422 `STUDENT_NOT_IN_SECTION`, one error per stranger). */
export function requireOnRoll(lines: readonly SheetLine[], onRoll: ReadonlySet<string>): void {
  const errors = lines.flatMap((line, index) =>
    onRoll.has(line.studentEnrolmentId)
      ? []
      : [fieldError(at(index, 'studentEnrolmentId'), ErrorCode.STUDENT_NOT_IN_SECTION)],
  );
  if (errors.length > 0) {
    throw new AppException(HttpStatus.UNPROCESSABLE_ENTITY, ErrorCode.STUDENT_NOT_IN_SECTION, {
      errors,
    });
  }
}

/** No mark is above what the paper is marked out of (422 `MARKS_ABOVE_MAX`, one error per line over). */
export function requireWithinMax(lines: readonly SheetLine[], maxMarks: number): void {
  const errors = lines.flatMap((line, index) =>
    line.obtainedMarks !== null && line.obtainedMarks > maxMarks
      ? [fieldError(at(index, 'obtainedMarks'), ErrorCode.MARKS_ABOVE_MAX)]
      : [],
  );
  if (errors.length > 0) {
    throw new AppException(HttpStatus.UNPROCESSABLE_ENTITY, ErrorCode.MARKS_ABOVE_MAX, { errors });
  }
}

/** Whether two lines of one student say the same: marks, Absent and remarks. */
export function sameLine(a: SheetLine, b: SheetLine): boolean {
  return (
    a.isAbsent === b.isAbsent && a.obtainedMarks === b.obtainedMarks && a.remarks === b.remarks
  );
}

/** Whether a save leaves the sheet's lines exactly as they are (a request that changes nothing writes nothing). */
export function sameLines(stored: readonly SheetLine[], wanted: readonly SheetLine[]): boolean {
  const before = new Map(stored.map((line) => [line.studentEnrolmentId, line]));
  return (
    before.size === wanted.length &&
    wanted.every((line) => {
      const was = before.get(line.studentEnrolmentId);
      return was !== undefined && sameLine(was, line);
    })
  );
}

/**
 * Every student on the paper's roll has a line, marks or Absent (422 `MARKS_INCOMPLETE`, with `missing`, how many have
 * none). A line of a student who has since left the roll is not asked about.
 */
export function requireComplete(onRoll: readonly string[], lines: readonly SheetLine[]): void {
  const marked = new Set(lines.map((line) => line.studentEnrolmentId));
  const missing = onRoll.filter((student) => !marked.has(student)).length;
  if (missing > 0) {
    throw new AppException(HttpStatus.UNPROCESSABLE_ENTITY, ErrorCode.MARKS_INCOMPLETE, {
      details: { missing },
    });
  }
}
