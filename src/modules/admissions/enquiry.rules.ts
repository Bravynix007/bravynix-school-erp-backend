import { AppException } from '../../common/http/app-exception.js';
import { ErrorCode, FieldErrorCode } from '../../common/http/error-codes.js';
import { fieldError } from '../../common/validation/field-error.js';

/** What an enquiry is at (PRD 7.13, PRD 11.4): "Pending" is any open status, "Joined" is Admitted. */
export const EnquiryStatus = {
  New: 1,
  FollowUp: 2,
  Visited: 3,
  Interested: 4,
  Admitted: 5,
  NotInterested: 6,
  Closed: 7,
} as const;
export const ENQUIRY_STATUSES = [1, 2, 3, 4, 5, 6, 7] as const;
/** The statuses that still want a follow-up: they keep a follow-up date and feed Action Required and the reminder. */
export const OPEN_STATUSES = [1, 2, 3, 4] as const;
/** The statuses that end the follow-up: the date is cleared. */
export const ENDED_STATUSES = [6, 7] as const;

/** Where the enquiry came from (PRD 11.4): 1 Walk-in to 9 Other. */
export const ENQUIRY_SOURCES = [1, 2, 3, 4, 5, 6, 7, 8, 9] as const;
export const GENDERS = [1, 2, 3] as const;

export const MAX_REMARKS = 2000;
export const MAX_PERSON_NAME = 150;

export function isOpen(status: number): boolean {
  return (OPEN_STATUSES as readonly number[]).includes(status);
}

/**
 * The follow-up date an enquiry keeps once it is at `status` (API design 10.29): an open status keeps the date it is
 * given, and the date must be today or later; Admitted keeps the date it had; Not interested and Closed clear it.
 * 400 `OUT_OF_RANGE` on `followUpDate` for a past date.
 */
export function followUpDateFor(
  status: number,
  requested: string | null | undefined,
  current: string | null,
  today: string,
): string | null {
  if ((ENDED_STATUSES as readonly number[]).includes(status)) return null;
  const date = requested === undefined ? current : requested;
  if (isOpen(status) && requested != null && requested < today) {
    throw AppException.validation([fieldError('followUpDate', FieldErrorCode.OUT_OF_RANGE)]);
  }
  return date;
}

/** An enquiry that has become a student is settled: it is not edited, followed up or converted again (the status matrix, API design 22). */
export function requireNotConverted(row: { converted_student_id: string | null }): void {
  if (row.converted_student_id !== null) {
    throw AppException.conflict(ErrorCode.ENQUIRY_ALREADY_CONVERTED);
  }
}

/** Whether Convert to student is offered: Admitted and not converted yet. */
export function canConvert(row: {
  enquiry_status: number;
  converted_student_id: string | null;
}): boolean {
  return row.enquiry_status === EnquiryStatus.Admitted && row.converted_student_id === null;
}
