/**
 * The words of an import's results: what is wrong with a row, what to do about it, and the line that sums a run up.
 * Column names are those of the file's header, and the values a cell may hold are the file's own, so both are passed
 * in and stay as the file writes them.
 */
export interface ImportTexts {
  columnCount(expected: number, found: number): string;
  checkCommas: string;
  required(column: string): string;
  longerThan(column: string, max: number): string;
  useAtMost(max: number): string;
  useAtMostOrEmpty(max: number): string;
  useAtMostEachPart(max: number): string;
  writeStudentName: string;
  writePersonName: string;
  writeGuardianName: string;
  writePhone: string;
  invalidPhone(column: string): string;
  writeRollNumber: string;
  notAClass(name: string): string;
  notASection(section: string, className: string): string;
  addClassFirst: string;
  addSectionFirst: string;
  writeSection: string;
  writeOneOf(names: string, more: boolean): string;
  orLeaveEmpty(fix: string): string;
  invalidEmail(column: string): string;
  writeEmail: string;
  writeEmailOrEmpty: string;
  writeLoginEmail: string;
  noCategories: string;
  noDesignations: string;
  notACategory(name: string): string;
  notADesignation(name: string): string;
  notAGender(value: string): string;
  notAnEmploymentType(value: string): string;
  notADate(column: string): string;
  writeDate: string;
  sameAsRow(column: string, row: number): string;
  ownRollNumber: string;
  ownEmail: string;
  ownEmployeeId: string;
  rollNumberUsed: string;
  rollNumberUsedFix: string;
  guardianEmailNotParent: string;
  guardianEmailNotLinked: string;
  anotherGuardianEmail: string;
  chooseActiveYear: string;
  openSectionAgain: string;
  uploadAgain: string;
  employeeIdUsed: string;
  alreadyStaff: string;
  alreadyStaffFix: string;
  emailNotStaff: string;
  emailNotLinked: string;
  anotherEmail: string;
  checked(ready: number, mistakes: number): string;
  studentsImported(imported: number, skipped: number): string;
  staffImported(imported: number, skipped: number): string;
}
