import { AppException, type FieldError } from '../../common/http/app-exception.js';
import { ErrorCode, FieldErrorCode } from '../../common/http/error-codes.js';
import { addDays } from '../../common/time/calendar-days.js';
import { fieldError } from '../../common/validation/field-error.js';
import type { AuditValues } from '../../platform/audit/index.js';
import type { GuardianDto } from './student.dto.js';
import type { GuardianRow, PlacedRow, StudentRow } from './student.repository.js';

/** The dates of a student's record that must agree with each other (PRD 7.6). */
export interface StudentDatesInput {
  dateOfBirth?: string | null;
  admissionDate?: string | null;
  /** The first day of the child's current enrolment: the admission is on or before it (STU-04). */
  enrolledDate?: string;
}

/** What a new student's dates and guardians must satisfy beyond the shape of the body (PRD 7.6, DDD 9.6). */
export interface StudentRuleInput extends StudentDatesInput {
  guardians: readonly Pick<GuardianDto, 'isPrimary' | 'email'>[];
}

/** The earliest year a date of birth can be, as for staff (a typing slip, not a person). */
const EARLIEST_BIRTH = '1900-01-01';

/**
 * The date problems: the date of birth is from 1900 and before `today`, the admission is not before it, and, when the
 * enrolment is known, not after the day the child started in their class.
 */
function dateProblems(input: StudentDatesInput, today: string): FieldError[] {
  const problems: FieldError[] = [];
  if (input.dateOfBirth && (input.dateOfBirth >= today || input.dateOfBirth < EARLIEST_BIRTH)) {
    problems.push(fieldError('dateOfBirth', FieldErrorCode.INVALID_VALUE));
  }
  if (input.dateOfBirth && input.admissionDate && input.admissionDate < input.dateOfBirth) {
    problems.push(fieldError('admissionDate', FieldErrorCode.INVALID_VALUE));
  } else if (
    input.enrolledDate &&
    input.admissionDate &&
    input.admissionDate > input.enrolledDate
  ) {
    problems.push(fieldError('admissionDate', FieldErrorCode.INVALID_VALUE));
  }
  return problems;
}

/**
 * 400 `INVALID_VALUE` on a date that breaks a rule: the date of birth is from 1900 and before `today`, and the
 * admission date is not before it. STU-04 checks the dates as they will stand, the stored one for a field not sent.
 */
export function requireValidDates(input: StudentDatesInput, today: string): void {
  const problems = dateProblems(input, today);
  if (problems.length > 0) throw AppException.validation(problems);
}

/**
 * The primary guardian's email is the login a student always has (owner decision, 29 Dec 2026), so a primary without one
 * is `REQUIRED` on `field`. The other guardians may be contacts alone.
 */
function loginEmailProblems(
  guardian: Pick<GuardianDto, 'isPrimary' | 'email'>,
  field: string,
): FieldError[] {
  return guardian.isPrimary && !guardian.email ? [fieldError(field, FieldErrorCode.REQUIRED)] : [];
}

/** 400 on `email` for a guardian who would be the primary without one (GDN-02, GDN-03). */
export function requireLoginEmail(guardian: Pick<GuardianDto, 'isPrimary' | 'email'>): void {
  const problems = loginEmailProblems(guardian, 'email');
  if (problems.length > 0) throw AppException.validation(problems);
}

/**
 * 400 on every field that breaks a rule, in the order of the form: the dates as above (`INVALID_VALUE`), a primary
 * guardian without an email (`REQUIRED`), and two guardians who share an email (`INVALID_VALUE`: one email is one person,
 * so the second would be the same login twice). Then 422 `PRIMARY_GUARDIAN_REQUIRED` unless exactly one guardian is
 * primary. Dates are `YYYY-MM-DD`, so they compare as text.
 */
export function requireValidStudent(input: StudentRuleInput, today: string): void {
  const problems = dateProblems(input, today);
  const seen = new Set<string>();
  input.guardians.forEach((guardian, index) => {
    problems.push(...loginEmailProblems(guardian, `guardians[${index}].email`));
    const email = guardian.email?.toLowerCase();
    if (email === undefined) return;
    if (seen.has(email))
      problems.push(fieldError(`guardians[${index}].email`, FieldErrorCode.INVALID_VALUE));
    seen.add(email);
  });
  if (problems.length > 0) throw AppException.validation(problems);
  if (input.guardians.filter((guardian) => guardian.isPrimary).length !== 1) {
    throw AppException.businessRule(ErrorCode.PRIMARY_GUARDIAN_REQUIRED);
  }
}

/**
 * STU-08: the day a move takes effect when none is sent: today, or the day the current placement begins when that is
 * later (a child placed from a later day, as one admitted ahead, is corrected in place), and never after the year ends.
 */
export function defaultMoveDate(currentStart: string, today: string, yearEnd: string): string {
  const day = today > currentStart ? today : currentStart;
  return day < yearEnd ? day : yearEnd;
}

/**
 * STU-08: the last day a move can be dated: tomorrow, so that a move after today's register takes effect from the next
 * day, or the day the current placement begins when that is later, and never after the year ends.
 */
export function latestMoveDate(currentStart: string, today: string, yearEnd: string): string {
  const tomorrow = addDays(today, 1);
  const latest = tomorrow > currentStart ? tomorrow : currentStart;
  return latest < yearEnd ? latest : yearEnd;
}

/**
 * STU-08: the move takes effect on a day that is not before the current placement began (the old row must keep at
 * least its first day) and not after `latestMoveDate`. 400 `INVALID_VALUE` on `effectiveDate` otherwise.
 */
export function requireValidMoveDate(
  effectiveDate: string,
  currentStart: string,
  today: string,
  yearEnd: string,
): void {
  if (
    effectiveDate > latestMoveDate(currentStart, today, yearEnd) ||
    effectiveDate < currentStart
  ) {
    throw AppException.validation([fieldError('effectiveDate', FieldErrorCode.INVALID_VALUE)]);
  }
}

/** `******3210`: enough to tell which number, not enough to use it. */
const maskPhone = (number: string): string =>
  `${'*'.repeat(Math.max(number.length - 4, 0))}${number.slice(-4)}`;

/** How a deactivation ended the enrolment and the placement: the dates and the enrolment's status and outcome. */
export interface EnrolmentEnding {
  placementEnd: string;
  /** 1 Active (the child left), 0 Cancelled. */
  status: number;
  left: string | null;
  outcome: number | null;
}

/**
 * What the audit entry of a deactivation says about the enrolment and the placement, so the entry shows what became of
 * them: before the deactivation they are open and active, after it they carry the dates and the outcome.
 */
export function enrolmentAuditView(ending: EnrolmentEnding | undefined): AuditValues {
  return {
    placementEndDate: ending?.placementEnd ?? null,
    enrolmentStatus: ending?.status ?? 1,
    enrolmentLeftDate: ending?.left ?? null,
    enrolmentOutcome: ending?.outcome ?? null,
  };
}

/**
 * What the audit log keeps of a student (DDD 9.12): names, codes, dates and where the child sits. The email, the
 * address lines and the guardians' numbers and emails are personal data the entry does not need, so they are left out;
 * a phone number shows as its last four digits.
 */
export function studentAuditView(
  row: StudentRow,
  placed: PlacedRow | undefined,
  guardians: readonly GuardianRow[],
): AuditValues {
  return {
    admissionNo: row.admission_no,
    firstName: row.first_name,
    lastName: row.last_name,
    gender: row.gender,
    dateOfBirth: row.date_of_birth,
    bloodGroup: row.blood_group,
    nationality: row.nationality,
    photoFileId: row.photo_file_id,
    admissionDate: row.admission_date,
    mobile: row.mobile_number === null ? null : maskPhone(row.mobile_number),
    alternateNumber: row.alternate_number === null ? null : maskPhone(row.alternate_number),
    addressLines: [row.address_line_1, row.address_line_2].filter(Boolean).length,
    countryId: row.country_id,
    stateId: row.state_id,
    cityId: row.city_id,
    pincode: row.pincode,
    academicYearId: placed?.academic_year_id ?? null,
    classId: placed?.class_id ?? null,
    sectionId: placed?.section_id ?? null,
    rollNumber: placed?.roll_number ?? null,
    placementStartDate: placed?.start_date ?? null,
    guardians: guardians.map((guardian) => ({
      firstName: guardian.first_name,
      lastName: guardian.last_name,
      relation: guardian.relation,
      phone: maskPhone(guardian.phone_number),
      hasLogin: guardian.user_id !== null,
      isPrimary: guardian.is_primary,
      isEmergencyContact: guardian.is_emergency_contact,
    })),
    status: row.status,
    inactiveReason: row.inactive_reason,
  };
}

/**
 * What the audit log keeps of one guardian (DDD 9.12): the names, the relation and the flags. The numbers show as their
 * last four digits and the email is left out (the entry of an email change has it masked).
 */
export function guardianAuditView(guardian: GuardianRow): AuditValues {
  return {
    firstName: guardian.first_name,
    lastName: guardian.last_name,
    relation: guardian.relation,
    phone: maskPhone(guardian.phone_number),
    alternatePhone: guardian.alternate_phone === null ? null : maskPhone(guardian.alternate_phone),
    occupation: guardian.occupation,
    hasLogin: guardian.user_id !== null,
    isPrimary: guardian.is_primary,
    isEmergencyContact: guardian.is_emergency_contact,
    status: guardian.status,
  };
}
