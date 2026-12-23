/**
 * Made-up data at launch size for the load test (load/README.md): by default 20 Institutions of 750 students, the
 * first of them twice that size, each section with its teacher, a parent login for every student, eight weeks of
 * attendance, fees and diary entries, and every student's enrolment of the year before.
 * Every email ends in `@load.test`. `npm run load:seed` writes it only into a database named `school_erp_load`, once.
 */
import { sql, type Kysely, type Transaction } from 'kysely';
import { newId } from '../common/ids/ids.js';
import { fromCents, toCents } from '../common/money/money.js';
import { figuresOf, linesFor, planInstalments } from '../modules/fees/fee-account.rules.js';
import {
  clearScope,
  commonSubjects,
  insertAcademicYears,
  insertClasses,
  insertClassesOffered,
  insertSubjects,
  scopeTo,
  type SeedClass,
} from './academic-seed.js';
import { insertExams } from './exams-seed.js';
import {
  feeCategories,
  feeDueDates,
  insertFeeStructure,
  type SeedFeeStructure,
} from './fees-seed.js';

export const LOAD_DATABASE = 'school_erp_load';

/** The academic year the data is written in; the test marks today's attendance, so today must fall inside it. */
export const LOAD_YEAR = { name: '2026-2027', startDate: '2026-06-01', endDate: '2027-03-31' };
/** Schools keep their past years, and screens pick a student's latest placement among them. */
const PREVIOUS_YEAR = { name: '2025-2026', startDate: '2025-06-01', endDate: '2026-03-31' };

const STUDENTS_PER_SECTION = 30;
const SECTION_CODES = ['A', 'B', 'C', 'D', 'E'];
/** Ten classes of five sections. */
const MAX_STUDENTS = 10 * SECTION_CODES.length * STUDENTS_PER_SECTION;
const INSTITUTIONS_PER_SOCIETY = 2;
const SCHOOL_DAYS_OF_HISTORY = 48;
const NOTICES_PER_PARENT = 5;

export interface LoadSize {
  institutions: number;
  studentsPerInstitution: number;
}

export interface LoadPerson {
  userId: string;
  societyId: string;
}

export interface LoadInstitution {
  id: string;
  owner: LoadPerson;
  admin: LoadPerson;
  /** The teacher of the section of the same place, who also sets and marks its paper. */
  teachers: LoadPerson[];
  classIds: string[];
  sectionIds: string[];
  /** The Unit Test 1 paper of each section, in the order of the sections. */
  paperIds: string[];
  feeAccountIds: string[];
}

export interface LoadData {
  institutions: LoadInstitution[];
  parents: (LoadPerson & { studentId: string; email: string })[];
}

type Row = Record<string, unknown>;

/** Many rows in one statement: the database reads each value as its column's type. */
export async function insertRows(
  db: Kysely<unknown>,
  table: string,
  rows: readonly Row[],
): Promise<void> {
  if (rows.length === 0) return;
  const columns = sql.join(Object.keys(rows[0]!).map((name) => sql.ref(name)));
  await sql`
    insert into ${sql.table(table)} (${columns})
    select ${columns} from jsonb_populate_recordset(null::${sql.table(table)}, ${JSON.stringify(rows)}::jsonb)
  `.execute(db);
}

/** The weekdays and Saturdays before `today` that attendance history is written for, the latest first. */
export function schoolDaysBefore(today: string, count: number, from: string): string[] {
  const days: string[] = [];
  const day = new Date(`${today}T00:00:00Z`);
  while (days.length < count) {
    day.setUTCDate(day.getUTCDate() - 1);
    const date = day.toISOString().slice(0, 10);
    if (date < from) break;
    if (day.getUTCDay() !== 0) days.push(date);
  }
  return days;
}

/** The command writes into the load database and nothing else: the data is far too large to take back out of another. */
export async function requireLoadDatabase(db: Kysely<unknown>): Promise<void> {
  const { rows } = await sql<{ name: string }>`select current_database() as name`.execute(db);
  if (rows[0]?.name !== LOAD_DATABASE) {
    throw new Error(`Load data is written only into ${LOAD_DATABASE}, not ${rows[0]?.name}`);
  }
}

export async function writeLoadSeed(
  db: Transaction<unknown>,
  size: LoadSize,
  today: string,
): Promise<LoadData> {
  if (today < LOAD_YEAR.startDate || today > LOAD_YEAR.endDate) {
    throw new Error(`Today (${today}) is outside the load data's year: update LOAD_YEAR`);
  }
  if (size.studentsPerInstitution > MAX_STUDENTS) {
    throw new Error('At most 1,500 students an Institution');
  }

  await sql`select set_config('app.role_code', '1', true)`.execute(db);
  const data: LoadData = { institutions: [], parents: [] };
  let society = { id: '', owner: '' };
  for (let n = 0; n < size.institutions; n++) {
    if (n % INSTITUTIONS_PER_SOCIETY === 0) {
      society = await writeSociety(db, n / INSTITUTIONS_PER_SOCIETY + 1);
    }
    // Schools are not all one size, and what reads a whole school is slowest in the largest.
    const studentCount =
      n === 0
        ? Math.min(2 * size.studentsPerInstitution, MAX_STUDENTS)
        : size.studentsPerInstitution;
    await writeInstitution(db, data, { n, society, studentCount, today });
  }
  return data;
}

async function writeSociety(
  db: Kysely<unknown>,
  number: number,
): Promise<{ id: string; owner: string }> {
  const id = newId();
  const owner = newId();
  await insertRows(db, 'societies', [
    { id, name: `Load Test Society ${number}`, code: `LT${number}` },
  ]);
  await insertRows(db, 'users', [
    { id: owner, email: `owner${number}@load.test`, first_name: 'Load', account_status: 1 },
  ]);
  await insertRows(db, 'role_assignments', [
    { user_id: owner, role_code: 2, society_id: id, seat_no: 1 },
  ]);
  await insertSubjects(
    db,
    commonSubjects.map((subject) => ({ id: newId(), societyId: id, ...subject })),
  );
  return { id, owner };
}

async function writeInstitution(
  db: Kysely<unknown>,
  data: LoadData,
  at: {
    n: number;
    society: { id: string; owner: string };
    studentCount: number;
    today: string;
  },
): Promise<void> {
  const { society } = at;
  const sections = Math.ceil(at.studentCount / STUDENTS_PER_SECTION);
  const classCount = Math.ceil(sections / SECTION_CODES.length);
  const id = newId();
  const code = `LTS${at.n + 1}`;
  await insertRows(db, 'institutions', [
    {
      id,
      society_id: society.id,
      name: `Load Test School ${at.n + 1}`,
      code,
      address_line_1: 'Made-up address',
    },
  ]);
  const yearId = newId();
  const previousYearId = newId();
  await insertAcademicYears(db, [
    { id: previousYearId, institutionId: id, isCurrent: false, ...PREVIOUS_YEAR },
    { id: yearId, institutionId: id, isCurrent: true, ...LOAD_YEAR },
  ]);
  await insertClassesOffered(db, [
    { institutionId: id, categories: ['LOWER_PRIMARY', 'HIGHER_PRIMARY', 'HIGH_SCHOOL'] },
  ]);
  const classes: SeedClass[] = Array.from({ length: classCount }, (_, c) => ({
    id: newId(),
    institutionId: id,
    predefinedCode: `C${String(c + 1).padStart(2, '0')}`,
    streamName: null,
    sections: SECTION_CODES.slice(0, sections - c * SECTION_CODES.length).map((letter) => ({
      id: newId(),
      predefinedCode: letter,
      capacity: STUDENTS_PER_SECTION,
    })),
  }));
  await insertClasses(db, classes);
  const flat = classes.flatMap((entry) =>
    entry.sections.map((section) => ({ classId: entry.id, sectionId: section.id })),
  );

  const scoped = { society_id: society.id, institution_id: id };
  const inYear = { ...scoped, academic_year_id: yearId };
  await scopeTo(db, id, 'load data');

  // The admin and one teacher for each section, each with a login and a staff record.
  const staff = [`admin${at.n + 1}`, ...flat.map((_, s) => `teacher${at.n + 1}.${s + 1}`)].map(
    (key) => ({ key, userId: newId(), staffId: newId() }),
  );
  await insertRows(
    db,
    'users',
    staff.map((member) => ({
      id: member.userId,
      email: `${member.key}@load.test`,
      first_name: 'Load',
      account_status: 1,
    })),
  );
  const category = await sql<{ id: string }>`
    select id from class_categories order by display_order limit 1
  `.execute(db);
  await insertRows(
    db,
    'staff_members',
    staff.map((member, i) => ({
      id: member.staffId,
      society_id: society.id,
      home_institution_id: id,
      user_id: member.userId,
      employee_code: `EMP-${i + 1}`,
      first_name: 'Load',
      last_name: `Staff ${i + 1}`,
      class_category_id: category.rows[0]?.id,
      country_code: '91',
      mobile_number: String(9_100_000_000 + i),
      joining_date: LOAD_YEAR.startDate,
    })),
  );
  const [admin, ...teachers] = staff;
  await insertRows(db, 'role_assignments', [
    { user_id: admin!.userId, role_code: 3, ...scoped, staff_member_id: admin!.staffId },
  ]);
  const maths = await sql<{ id: string }>`
    select id from subjects where society_id = ${society.id} and code = 'MATH'
  `.execute(db);
  const subjectId = maths.rows[0]?.id;
  await insertRows(
    db,
    'teaching_assignments',
    flat.map((section, s) => ({
      ...inYear,
      section_id: section.sectionId,
      subject_id: subjectId,
      staff_member_id: teachers[s]!.staffId,
    })),
  );
  await insertRows(
    db,
    'class_teacher_assignments',
    flat.map((section, s) => ({
      ...inYear,
      section_id: section.sectionId,
      staff_member_id: teachers[s]!.staffId,
    })),
  );

  // Students, spread over the sections in order, each with a parent who has a login.
  const students = Array.from({ length: at.studentCount }, (_, i) => {
    const s = Math.floor(i / STUDENTS_PER_SECTION);
    return {
      id: newId(),
      enrolmentId: newId(),
      parentId: newId(),
      email: `parent${at.n + 1}.${i + 1}@load.test`,
      number: i + 1,
      roll: (i % STUDENTS_PER_SECTION) + 1,
      place: s,
      ...flat[s]!,
    };
  });
  await insertRows(
    db,
    'users',
    students.map((student) => ({
      id: student.parentId,
      email: student.email,
      first_name: 'Load',
      account_status: 1,
    })),
  );
  await insertRows(
    db,
    'students',
    students.map((student) => ({
      id: student.id,
      ...scoped,
      admission_no: `ADM-${student.number}`,
      first_name: 'Load',
      last_name: `Student ${student.number}`,
      admission_date: PREVIOUS_YEAR.startDate,
      country_code: '91',
      mobile_number: String(9_200_000_000 + student.number),
    })),
  );
  await insertRows(
    db,
    'student_enrolments',
    students.map((student) => ({
      id: student.enrolmentId,
      ...inYear,
      student_id: student.id,
      class_id: student.classId,
      enrolled_date: LOAD_YEAR.startDate,
    })),
  );
  await insertRows(
    db,
    'student_section_placements',
    students.map((student) => ({
      ...inYear,
      student_enrolment_id: student.enrolmentId,
      class_id: student.classId,
      section_id: student.sectionId,
      roll_number: String(student.roll),
      start_date: LOAD_YEAR.startDate,
    })),
  );
  await insertRows(
    db,
    'student_guardians',
    students.map((student) => ({
      ...scoped,
      student_id: student.id,
      user_id: student.parentId,
      first_name: 'Load',
      relation: 3,
      country_code: '91',
      phone_number: String(9_300_000_000 + student.number),
      email: student.email,
      is_primary: true,
      is_emergency_contact: true,
    })),
  );

  await writePreviousYear(db, { ...scoped, academic_year_id: previousYearId }, flat, students);

  // Attendance: each section, each school day; the student of one roll number, moving with the day, was absent.
  const days = schoolDaysBefore(at.today, SCHOOL_DAYS_OF_HISTORY, LOAD_YEAR.startDate);
  const sessions = days.flatMap((date, d) =>
    flat.map((section, s) => {
      const roster = students.filter((student) => student.place === s);
      return {
        id: newId(),
        date,
        sectionId: section.sectionId,
        roster,
        absent: roster[d % roster.length]!,
      };
    }),
  );
  await insertRows(
    db,
    'attendance_sessions',
    sessions.map((session) => ({
      id: session.id,
      ...inYear,
      section_id: session.sectionId,
      attendance_date: session.date,
      roster_count: session.roster.length,
      absent_count: 1,
      submitted_by: admin!.userId,
    })),
  );
  await insertRows(
    db,
    'attendance_exceptions',
    sessions.map((session) => ({
      attendance_session_id: session.id,
      student_enrolment_id: session.absent.enrolmentId,
      attendance_date: session.date,
      institution_id: id,
      attendance_status: 2,
    })),
  );

  await insertRows(
    db,
    'diary_entries',
    days.flatMap((date) =>
      flat.map((section) => ({
        ...inYear,
        section_id: section.sectionId,
        subject_id: subjectId,
        diary_date: date,
        description: 'Practise the exercises of the chapter.',
      })),
    ),
  );

  const paperIds = flat.map(() => newId());
  const examId = newId();
  await insertExams(db, [{ institutionId: id, academicYearId: yearId }], (_, e) =>
    e === 0 ? examId : newId(),
  );
  await scopeTo(db, id, 'load data');
  await insertRows(
    db,
    'exam_papers',
    flat.map((section, s) => ({
      id: paperIds[s],
      ...inYear,
      exam_id: examId,
      section_id: section.sectionId,
      subject_id: subjectId,
      exam_date: '2026-08-10',
      start_time: '09:00',
      end_time: '11:00',
      room_name: `Room ${s + 1}`,
      max_marks: 100,
      passing_marks: 35,
      subject_teacher_staff_member_id: teachers[s]!.staffId,
      invigilator_staff_member_id: teachers[s]!.staffId,
    })),
  );

  const feeAccountIds = await writeFees(db, at.n, { ...inYear, code }, classes, students);

  await insertRows(
    db,
    'inbox_items',
    students.flatMap((student) =>
      Array.from({ length: NOTICES_PER_PARENT }, (_, k) => ({
        user_id: student.parentId,
        ...scoped,
        category: 3,
        inbox_tab: 2,
        title: 'A note from the school',
        body: 'This is a made-up notice.',
        source_key: `load:${k}`,
      })),
    ),
  );
  await clearScope(db);

  const person = (userId: string): LoadPerson => ({ userId, societyId: society.id });
  data.institutions.push({
    id,
    owner: person(society.owner),
    admin: person(admin!.userId),
    teachers: teachers.map((teacher) => person(teacher.userId)),
    classIds: classes.map((entry) => entry.id),
    sectionIds: flat.map((section) => section.sectionId),
    paperIds,
    feeAccountIds,
  });
  data.parents.push(
    ...students.map((student) => ({
      ...person(student.parentId),
      studentId: student.id,
      email: student.email,
    })),
  );
}

/** Every student was a class lower the year before and was promoted; those of the lowest class repeated it. */
async function writePreviousYear(
  db: Kysely<unknown>,
  at: { society_id: string; institution_id: string; academic_year_id: string },
  sections: readonly { classId: string; sectionId: string }[],
  students: readonly { id: string; place: number; roll: number }[],
): Promise<void> {
  const enrolments = students.map((student) => {
    const promoted = student.place >= SECTION_CODES.length;
    return {
      id: newId(),
      student,
      outcome: promoted ? 1 : 2,
      ...sections[promoted ? student.place - SECTION_CODES.length : student.place]!,
    };
  });
  await insertRows(
    db,
    'student_enrolments',
    enrolments.map((enrolment) => ({
      id: enrolment.id,
      ...at,
      student_id: enrolment.student.id,
      class_id: enrolment.classId,
      enrolled_date: PREVIOUS_YEAR.startDate,
      outcome: enrolment.outcome,
    })),
  );
  await insertRows(
    db,
    'student_section_placements',
    enrolments.map((enrolment) => ({
      ...at,
      student_enrolment_id: enrolment.id,
      class_id: enrolment.classId,
      section_id: enrolment.sectionId,
      roll_number: String(enrolment.student.roll),
      start_date: PREVIOUS_YEAR.startDate,
      end_date: PREVIOUS_YEAR.endDate,
    })),
  );
}

/** One fee structure a class, and each student's account under it, unpaid. Returns the accounts. */
async function writeFees(
  db: Kysely<unknown>,
  n: number,
  at: { society_id: string; institution_id: string; academic_year_id: string; code: string },
  classes: readonly SeedClass[],
  students: readonly { enrolmentId: string; classId: string }[],
): Promise<string[]> {
  const structures = new Map<string, SeedFeeStructure>();
  for (const entry of classes) {
    const categoryIds = feeCategories.map(() => newId());
    const structure = {
      id: newId(),
      institutionId: at.institution_id,
      academicYearId: at.academic_year_id,
      classId: entry.id,
      categoryId: (k: number) => categoryIds[k]!,
    };
    structures.set(entry.id, structure);
    await insertFeeStructure(db, structure);
  }
  await scopeTo(db, at.institution_id, `fees of Institution ${n + 1}`);

  // Every account owes the same, worked out by the rules the API itself uses.
  const lines = linesFor(
    feeCategories.map((category, k) => ({
      id: String(k),
      amount: toCents(category.amount),
      discount: toCents(category.discount),
    })),
  );
  const totals = figuresOf(lines, 0n);
  const plan = planInstalments(
    totals.total,
    0n,
    feeDueDates.map((dueDate, k) => ({ instalmentNo: k + 1, dueDate })),
    undefined,
  );
  const scoped = { society_id: at.society_id, institution_id: at.institution_id };
  const accounts = students.map((student) => ({
    id: newId(),
    enrolmentId: student.enrolmentId,
    structure: structures.get(student.classId)!,
  }));
  await insertRows(
    db,
    'student_fee_accounts',
    accounts.map((account) => ({
      id: account.id,
      ...scoped,
      academic_year_id: at.academic_year_id,
      student_enrolment_id: account.enrolmentId,
      fee_structure_id: account.structure.id,
      base_amount: fromCents(totals.base),
      category_discount_amount: fromCents(totals.categoryDiscount),
      additional_concession_amount: '0.00',
      total_payable_amount: fromCents(totals.total),
      paid_amount: '0.00',
    })),
  );
  await insertRows(
    db,
    'student_fee_account_lines',
    accounts.flatMap((account) =>
      lines.map((line) => ({
        fee_account_id: account.id,
        fee_structure_category_id: account.structure.categoryId(Number(line.categoryId)),
        ...scoped,
        base_amount: fromCents(line.base),
        structure_discount_amount: fromCents(line.structureDiscount),
      })),
    ),
  );
  await insertRows(
    db,
    'student_fee_instalments',
    accounts.flatMap((account) =>
      plan.map((entry) => ({
        fee_account_id: account.id,
        instalment_no: entry.instalmentNo,
        ...scoped,
        due_date: entry.dueDate,
        amount_due: fromCents(entry.amountDue),
        amount_paid: fromCents(entry.amountPaid),
      })),
    ),
  );
  return accounts.map((account) => account.id);
}
