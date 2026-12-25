/**
 * User-facing messages per result code, in the 7 PRD languages
 * (API design 7.1). English is complete; other languages fall back to English
 * until translations are added. Messages must be safe to show to any user.
 */
export const SUPPORTED_LANGUAGES = ['en', 'hi', 'kn', 'ml', 'mr', 'ta', 'te'] as const;
export type Language = (typeof SUPPORTED_LANGUAGES)[number];

type Catalogue = Record<string, string>;

const en: Catalogue = {
  OK: 'OK',
  CREATED: 'Created',
  ACCEPTED: 'Accepted',
  PROMOTED: 'Promoted',
  ATTENDANCE_SUBMITTED: 'Attendance submitted',
  FEE_STRUCTURE_ADDED: 'Fees structure added successfully',
  PAYMENT_RECORDED: 'Payment recorded',
  NO_FEE_STRUCTURE: 'No fees structure',
  MALFORMED_JSON: 'The request body is not valid JSON',
  VALIDATION_FAILED: 'Please correct the highlighted fields',
  IDEMPOTENCY_KEY_REQUIRED: 'An Idempotency-Key header is required for this request',
  OUT_OF_RANGE: 'A value is out of the allowed range',
  INVALID_SORT: 'This list cannot be sorted that way',
  CURSOR_INVALID: 'This page link is no longer valid, please reload the list',
  RANGE_TOO_LARGE: 'Please choose a shorter date range',
  TOKEN_INVALID: 'Please sign in again',
  TOKEN_EXPIRED: 'Your session has expired, please sign in again',
  SESSION_ENDED: 'You have been signed out',
  FORBIDDEN: 'You are not authorized to view this page',
  NOT_ASSIGNED: 'You are not assigned to this class or subject',
  ACCESS_BLOCKED: 'Your access has been blocked, please contact your Institution',
  CHILD_ACCESS_BLOCKED: 'Access to this child has been blocked, please contact the school',
  SCOPE_NOT_ALLOWED: 'You may not make or change this for the whole Society',
  SUPPORT_READ_ONLY: 'Support access is read-only',
  NOT_FOUND: 'Not found',
  VERSION_CONFLICT: 'Someone else changed this; your changes were not saved',
  INVALID_STATE: 'This action is not possible right now',
  DUPLICATE: 'This already exists',
  IDEMPOTENCY_IN_PROGRESS: 'This request is already being processed',
  RESOURCE_BUSY: 'Someone else is changing this right now, please try again',
  PAYLOAD_TOO_LARGE: 'The request is too large',
  BATCH_TOO_LARGE: 'At most 500 students can be promoted at once',
  UNSUPPORTED_MEDIA_TYPE: 'Unsupported content type',
  IDEMPOTENCY_KEY_REUSED: 'This request key was already used for a different request',
  REFERENCE_INACTIVE: 'This choice is no longer available',
  SECTION_BLOCKED: 'Access is blocked for your group, please contact your Society',
  APP_UPDATE_REQUIRED: 'Please update the app to continue',
  RATE_LIMITED: 'Too many requests, please try again shortly',
  INTERNAL_ERROR: 'Something went wrong',
  SERVICE_UNAVAILABLE: 'The service is temporarily unavailable, please try again',
  // The AI assistant (API design 10.24)
  AI_DISABLED: 'The assistant is not available for this school.',
  AI_DAILY_LIMIT: 'Daily query limit reached.',
  AI_MONTHLY_LIMIT: 'Monthly AI limit reached for this school.',
  ALREADY_REPORTED: 'You have already reported this answer.',
  AI_PAUSED: 'The assistant is paused for now, please try again later.',
  AI_UNAVAILABLE: 'The assistant is busy, please try again.',
  // Login (API design 6.2, 10.1, 10.2)
  OTP_SENT_IF_REGISTERED: 'If this email is registered, a code has been sent',
  OTP_RESEND_TOO_SOON: 'Please wait a minute before asking for another code',
  OTP_REQUEST_LIMIT: 'Too many code requests, please try again later',
  AUTH_LOCKED: 'Too many failed attempts, please try again later',
  LOGIN_OK: 'Welcome back',
  OTP_INVALID: 'That code is not correct',
  OTP_EXPIRED: 'That code has expired, please ask for a new one',
  OTP_ATTEMPTS_EXCEEDED: 'Too many wrong codes, please try again later',
  ACCOUNT_BLOCKED: "This account is blocked and can't access the app",
  CONSOLE_NOT_ALLOWED: 'This account cannot sign in to the console',
  MFA_REQUIRED: 'Enter the code from your authenticator app',
  MFA_SETUP_STARTED: 'Scan the code with your authenticator app, then enter the code it shows',
  MFA_INVALID: 'That authenticator code is not correct',
  MFA_TOKEN_EXPIRED: 'This sign-in has timed out, please start again',
  MFA_NOT_ENROLLED: 'Set up your authenticator app first',
  MFA_ALREADY_ENROLLED: 'An authenticator app is already set up for this account',
  REFRESH_OK: 'Session renewed',
  REFRESH_TOKEN_INVALID: 'Please sign in again',
  REFRESH_TOKEN_REUSED: 'For your safety you have been signed out, please sign in again',
  LOGOUT_OK: 'You have been signed out',
  LOGOUT_ALL_OK: 'You have been signed out of every device',
  CONTEXT_NOT_AVAILABLE: 'You do not have access to that role',
  CONTEXT_SWITCHED: 'Role changed',
  // Accounts (API design 10.4d)
  SEAT_LIMIT_REACHED: 'The limit of three has been reached',
  LAST_OWNER: 'A Society must keep at least one Owner; add the new Owner first',
  ROLE_CONFLICT:
    'A Super Admin cannot also be a Society Owner, and a Society Owner cannot also be a Super Admin',
  EMAIL_IN_USE: 'This email already belongs to another person',
  EMPLOYEE_ID_TAKEN: 'Another active staff member of this Institution has this Employee ID',
  CANNOT_ACT_ON_SELF: 'You cannot do this to your own account',
  ALREADY_ADMIN: 'This person is already an Admin of this Institution',
  ALREADY_GUARDIAN: 'This person is already a guardian of this student',
  ADMIN_ACCESS_HELD: 'This person is an Admin of this Institution; revoke that access first',
  SUBJECT_ASSIGNED:
    'This staff member still teaches this subject in a section; end that assignment first',
  CLASS_TEACHER_TAKEN: 'This section already has a class teacher for the year; end that first',
  STAFF_BLOCKED: 'This staff member is blocked; lift the block first',
  STAFF_NOT_AT_INSTITUTION:
    'This person works at another Institution; make this one their home or an extra Institution first',
  SUBJECT_NOT_TAUGHT: 'This staff member cannot teach this subject; add it to their subjects first',
  NOT_LOCKED: 'This account is not locked',
  AUTHENTICATOR_LOCKED: 'The authenticator is locked; lift the lock first',
  // Platform dues (API design 10.22)
  NO_RATE_IN_FORCE: 'This Institution has no rate on or before the start of the period',
  TOTAL_NEGATIVE: 'The adjustment cannot take the total below zero',
  NOTE_REQUIRED: 'A note is required',
  RATE_STARTED: 'This rate has already started and can no longer be edited or deleted',
  RATE_IN_USE: 'A due uses this rate, so it cannot be edited or deleted',
  // Academic years (API design 10.4h)
  YEAR_OVERLAP: 'This year overlaps another academic year of the Institution',
  CURRENT_YEAR_LOCKED: 'The current year cannot be deactivated; make another year current first',
  CURRENT_YEAR_REQUIRED: 'This Institution has no current academic year; make one current first',
  // Period timings (API design 9.4)
  TIME_SLOT_OVERLAP: 'This period overlaps another period of the same year',
  TIME_SLOT_IN_USE: 'Timetable entries use this period; remove them first',
  // Grade bands (API design 12.2)
  GRADE_BAND_OVERLAP: 'This range overlaps another grade band of the Institution',
  // Class timetable (API design 12.6)
  INVALID_SLOT:
    'This period is not one of the Institution’s current year, or is a break and takes only a break',
  SECTION_SLOT_TAKEN: 'This section already has an entry in that period',
  TEACHER_DOUBLE_BOOKED: 'This teacher already has an entry in that period',
  // Exam papers (API design 12.6)
  PAPER_OVERLAP: 'This section already has a paper that overlaps that time',
  INVIGILATOR_DOUBLE_BOOKED: 'This invigilator already has a paper that overlaps that time',
  ROOM_TAKEN: 'This room already has a paper that overlaps that time',
  DATESHEET_PUBLISHED:
    'This datesheet is already published; changes to its papers tell the sections',
  DATESHEET_EMPTY: 'Add at least one paper before publishing the datesheet',
  EXAM_IN_USE: 'This exam still has papers; remove them first',
  PAPER_OUTSIDE_EXAM:
    'A paper of this exam is dated outside the new dates; move or remove it first',
  // Marks sheets (API design 10.14, 10.15)
  SHEET_NOT_EDITABLE: 'This marks sheet is locked or cancelled and can no longer be changed',
  MARKS_ABOVE_MAX: 'These marks are above the most the paper is marked out of',
  MARKS_INCOMPLETE: 'Please enter marks for all students',
  PAPER_HAS_MARKS: 'Marks are already entered for this paper; cancel its marks sheet first',
  // Results (API design 10.16)
  ALREADY_PUBLISHED:
    'This result is already published for the section; withdraw it to publish again',
  RESULT_PUBLISHED:
    'The section’s result is published from these marks; withdraw it before unlocking the sheet',
  SHEETS_NOT_LOCKED:
    'Every marks sheet of the section must be locked before its result is published',
  NO_GRADE_BANDS: 'Add the Institution’s grade bands before publishing a result',
  NO_PAPERS: 'This section has no paper in the exam, so there is no result to publish',
  // Attendance (API design 10.10, 10.11)
  ATTENDANCE_ALREADY_SUBMITTED: 'Attendance for this section and date has already been submitted',
  SESSION_VOIDED: 'This attendance session was voided and can no longer be changed',
  ATTENDANCE_TAKEN:
    'The student’s section already has attendance taken from that date; date the move after it, or void that day’s attendance first',
  ROSTER_CHANGED: 'The students of this section changed; reload the list and mark again',
  DATE_IN_FUTURE: 'This date has not come yet',
  DATE_OUTSIDE_CURRENT_YEAR: 'This date is outside the current academic year',
  DATE_TOO_OLD: 'This date is more than 7 days back',
  DATE_IS_HOLIDAY: 'This date is a holiday for this class',
  OUTSIDE_ACADEMIC_YEAR: 'This month or day is outside every academic year of the school',
  STUDENT_NOT_IN_SECTION: 'A student marked is not in this section on this date',
  // Classes and sections (API design 10.4j, 10.4c)
  CLASS_NOT_OFFERED: 'This Institution does not offer the category of this class',
  STREAM_NOT_ALLOWED: 'Only Pre-University classes have a stream',
  CATEGORY_IN_USE: 'A class of this category exists, so the Institution must keep offering it',
  // Students (API design 10.6)
  ADMISSION_NO_TAKEN: 'Another active student of this Institution has this Admission ID',
  ROLL_NUMBER_TAKEN: 'Another student of this section has this roll number',
  ENQUIRY_NOT_ADMITTED: 'Only an admitted enquiry can become a student',
  ENQUIRY_ALREADY_CONVERTED: 'This enquiry has already become a student',
  ALREADY_ENROLLED: 'The student is already in a class in that academic year',
  HAS_STUDENTS: 'Students are placed here, so it cannot be deactivated',
  IMPORT_ALREADY_RUNNING: 'A student import is already running for this Institution',
  SECTION_NOT_IN_CLASS: 'This section does not belong to the class',
  YEAR_NOT_ACTIVE: 'This academic year is not active',
  INACTIVE_SECTION: 'This section is deactivated',
  PRIMARY_GUARDIAN_REQUIRED: 'Exactly one guardian must be the primary guardian',
  GUARDIAN_LIMIT_REACHED: 'A student can have at most five guardians',
  LAST_GUARDIAN: 'A student must keep at least one guardian',
  NO_CURRENT_PLACEMENT: 'The student is not in a class this year',
  TARGET_YEAR_NOT_AFTER_SOURCE: 'The new academic year must begin after the current one',
  NOT_FINAL_CLASS: 'Only the last class of the Institution can be completed',
  TARGET_CLASS_BELOW_SOURCE: 'A student cannot be promoted to a lower class',
  CLASS_UNCHANGED: 'The student is in this class already; change the section instead',
  // Fees (API design 10.17)
  FEE_STRUCTURE_EXISTS: 'This class or section already has a fees structure for the year',
  DUPLICATE_CATEGORY: 'Two fee categories have the same name',
  CONFIRMATION_REQUIRED:
    'Students have already paid under this structure; confirm to change their fees',
  FEE_STRUCTURE_IN_USE: 'Students have paid under this structure; cancel their receipts first',
  FEE_STRUCTURE_REQUIRED:
    'This student has paid fees, so the new class or section needs a fees structure first',
  DISCOUNT_EXCEEDS_TOTAL: 'Discount cannot exceed total fee',
  INSTALMENTS_DONT_ADD_UP: 'The instalments must add up to the total payable',
  INSTALMENT_DATE_OUTSIDE_YEAR: 'An instalment date is outside the academic year',
  INSTALMENT_DATES_NOT_ASCENDING: 'Each instalment must fall after the one before it',
  WOULD_OVERPAY:
    'This change would leave a student having paid more than the fees; cancel or adjust a receipt first',
  AMOUNT_EXCEEDS_BALANCE: 'The amount is more than the student still owes',
  ACCOUNT_CLOSED: 'This fee account is closed',
  ALREADY_CANCELLED: 'This receipt is already cancelled',
  // Files (API design 15)
  ALREADY_CONFIRMED: 'This file has already been confirmed',
  FILE_TOO_LARGE: 'The file is larger than 5 MB',
  FILE_TYPE_NOT_ALLOWED: 'This type of file is not allowed here',
  UPLOAD_NOT_FOUND: 'The file has not arrived yet; send it and confirm again',
  FILE_NOT_READY: 'The file is not ready; upload it again and confirm it',
  CSV_HEADER_INVALID:
    'The first row must be exactly: Name,RollNumber,Class,Section,GuardianName,GuardianPhone,GuardianEmail',
  CSV_TOO_LARGE:
    'The file has more than 5,000 student rows; split it and import the parts one by one',
  CSV_UNREADABLE: 'The file could not be read as a UTF-8 CSV file',
  IMPORT_FAILED: 'The import stopped before it could finish; some students may have been added',
  FILE_CHECK_FAILED: 'The file is not what it was said to be and was discarded',
  URL_NOT_ALLOWED: 'This link cannot be used; use the https address of a picture',
  // Full Institution export (API design 16)
  EXPORT_ALREADY_RUNNING: 'An export of this Institution is already running',
  CONFIRMATION_MISMATCH: 'That is not the name of the Society',
  EXPORT_MISSING: 'Export each Institution first, or say why it needs none',
  EXPORT_NOT_READY: 'The export has not finished, so there is nothing to download yet',
  EXPORT_FAILED: 'The export stopped before it could finish; start it again',
  URL_FETCH_FAILED:
    'The picture could not be fetched from this link; check it, or upload the picture instead',
  // Identity numbers (API design 10.8, 10.9)
  INVALID_AADHAAR: 'This is not a valid Aadhaar number',
  AADHAAR_EXISTS_IN_SOCIETY: 'This Aadhaar number is already recorded for someone in this Society',
  AADHAAR_DUPLICATE_IN_INSTITUTION:
    'This Aadhaar number is already recorded for a student of this school',
  NOT_SET: 'No value has been set',
  REVEAL_LIMIT: 'You have reached the limit of ID reveals for today; try again tomorrow',
  // Field codes
  REQUIRED: 'This field is required',
  FIELD_NOT_ALLOWED: 'This field is not allowed',
  INVALID_TYPE: 'This value has the wrong type',
  INVALID_FORMAT: 'This value has the wrong format',
  TOO_SHORT: 'This value is too short',
  TOO_LONG: 'This value is too long',
  TOO_FEW: 'Add more items',
  TOO_MANY: 'There are too many items',
  INVALID_CODE: 'This value is not in the list',
  INVALID_VALUE: 'This value is not allowed',
};

const catalogues: Partial<Record<Language, Catalogue>> = { en };

export function resolveLanguage(acceptLanguage: string | undefined): Language {
  if (!acceptLanguage) return 'en';
  const tags = acceptLanguage
    .split(',')
    .map((part) => {
      const [tag = '', q] = part.trim().split(';q=');
      const weight = q === undefined ? 1 : Number(q);
      // A malformed weight counts as 1; q=0 means "not acceptable" (RFC 9110 12.4.2).
      return { lang: tag.toLowerCase().split('-')[0], q: Number.isFinite(weight) ? weight : 1 };
    })
    .filter((t) => t.q > 0)
    .toSorted((a, b) => b.q - a.q);
  const match = tags.find((t) => (SUPPORTED_LANGUAGES as readonly string[]).includes(t.lang ?? ''));
  return (match?.lang as Language | undefined) ?? 'en';
}

export function message(code: string, language: Language = 'en'): string {
  return catalogues[language]?.[code] ?? en[code] ?? code;
}
