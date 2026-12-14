import type { ChildFacts } from './child-facts.js';

const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const TIERS: Record<number, string> = { 1: 'Silver', 2: 'Gold', 3: 'Platinum' };
const NOT_AVAILABLE = 'not available right now';

/** The most free text of one entry that goes into the summary. */
const TEXT_LIMIT = 160;

/** How many days ahead an exam or a fee still counts as coming up for a suggested question. */
export const COMING_UP_DAYS = 7;

/**
 * Free text a teacher or admin wrote (homework, a star, an event title) as one short line with anything that looks like
 * an email address or a phone number taken out, so the summary carries no contact detail whatever was typed (SDD 13.6).
 */
export function plainText(text: string, limit = TEXT_LIMIT): string {
  const line = text
    .replaceAll(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, '')
    .replaceAll(/\+?\d[\d\s-]{6,}\d/g, '')
    .replaceAll(/\s+/g, ' ')
    .trim();
  return line.length > limit ? `${line.slice(0, limit - 1).trimEnd()}…` : line;
}

/** The weekday of a `YYYY-MM-DD` date. */
export function weekdayOf(date: string): string {
  return DAY_NAMES[new Date(`${date}T00:00:00Z`).getUTCDay()]!;
}

/** Whole days from `from` to `to` (both `YYYY-MM-DD`); negative when `to` is earlier. */
export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

const rupees = (amount: string): string => `Rs ${amount}`;

const percent = (value: number | null): string =>
  value === null ? 'no day marked yet' : `${value}%`;

function attendanceLine(facts: ChildFacts): string {
  const a = facts.attendance;
  if (a === null) return `ATTENDANCE: ${NOT_AVAILABLE}.`;
  const today = a.todayStatus.replaceAll('_', ' ');
  return (
    `ATTENDANCE: today ${today}; this month (${a.month}) ${percent(a.monthPercentage)} ` +
    `with ${a.absentDaysThisMonth} absent day(s); this academic year so far ${percent(a.yearPercentage)}.`
  );
}

function resultLines(facts: ChildFacts): string {
  if (facts.results === null) return `MARKS: ${NOT_AVAILABLE}.`;
  if (facts.results.length === 0) return 'MARKS: no result has been published yet.';
  const lines = facts.results.map((result) => {
    const subjects = result.subjects
      .map((s) => `${s.subject} ${s.absent ? 'absent' : `${s.obtained ?? 0}/${s.max}`}`)
      .join(', ');
    const grade = result.grade === null ? '' : `, grade ${result.grade}`;
    return `- ${result.exam}: ${result.obtained}/${result.max} (${result.percentage}%${grade}, ${
      result.passed ? 'passed' : 'not passed'
    }); ${subjects}`;
  });
  return ['MARKS (published results, newest first):', ...lines].join('\n');
}

function examLines(facts: ChildFacts): string {
  if (facts.upcomingExams === null) return `EXAMS: ${NOT_AVAILABLE}.`;
  if (facts.upcomingExams.length === 0) return 'EXAMS: no exam is coming up.';
  return [
    'EXAMS coming up:',
    ...facts.upcomingExams.map((exam) => `- ${exam.name}: ${exam.startDate} to ${exam.endDate}`),
  ].join('\n');
}

function homeworkLines(facts: ChildFacts): string {
  if (facts.homework === null) return `HOMEWORK: ${NOT_AVAILABLE}.`;
  if (facts.homework.length === 0) return 'HOMEWORK: no diary entry in the last three days.';
  return [
    'HOMEWORK (diary, newest first):',
    ...facts.homework.map((h) => `- ${h.date} ${h.subject}: ${plainText(h.description)}`),
  ].join('\n');
}

function feeLines(facts: ChildFacts): string {
  const fees = facts.fees;
  if (fees === null) return `FEES: ${NOT_AVAILABLE}.`;
  if (!fees.billed) return 'FEES: no fee structure applies to the student this year.';
  const open = fees.instalments.filter((i) => i.status !== 'paid');
  const due =
    open.length === 0
      ? 'every instalment is paid.'
      : `open instalments: ${open
          .map(
            (i) =>
              `no. ${i.no} ${rupees(i.amountDue)} due ${i.dueDate} (${i.status.replaceAll('_', ' ')})`,
          )
          .join('; ')}.`;
  return `FEES: total ${rupees(fees.totalPayable)}, paid ${rupees(fees.paid)}, balance ${rupees(fees.balance)}; ${due}`;
}

function timetableLines(facts: ChildFacts): string {
  if (facts.timetable === null) return `TIMETABLE: ${NOT_AVAILABLE}.`;
  if (facts.timetable.length === 0) return 'TIMETABLE: no periods are set up.';
  return [
    'TIMETABLE (week):',
    ...facts.timetable.map(
      (day) =>
        `- ${DAY_NAMES[day.dayOfWeek % 7]}: ${day.periods.map((p) => `${p.start}-${p.end} ${p.subject}`).join(', ')}`,
    ),
  ].join('\n');
}

function eventLines(facts: ChildFacts): string {
  if (facts.events === null) return `EVENTS AND HOLIDAYS: ${NOT_AVAILABLE}.`;
  if (facts.events.length === 0) return 'EVENTS AND HOLIDAYS: none coming up.';
  return [
    'EVENTS AND HOLIDAYS coming up:',
    ...facts.events.map(
      (e) =>
        `- ${plainText(e.title, 80)}${e.holiday ? ' (holiday)' : ''}: ${e.startDate}${e.endDate === e.startDate ? '' : ` to ${e.endDate}`}`,
    ),
  ].join('\n');
}

function starLines(facts: ChildFacts): string {
  const stars = facts.stars;
  if (stars === null) return `ACHIEVEMENTS: ${NOT_AVAILABLE}.`;
  if (stars.total === 0) return 'ACHIEVEMENTS: no star yet.';
  return [
    `ACHIEVEMENTS: ${stars.total} star(s): ${stars.platinum} Platinum, ${stars.gold} Gold, ${stars.silver} Silver. Recent:`,
    ...stars.recent.map((s) => `- ${TIERS[s.tier] ?? 'Star'}: ${plainText(s.description)}`),
  ].join('\n');
}

/**
 * The summary the model reads, as plain text (PRD 7.15: one summary per child from seven sources). It names nobody.
 * A source that could not be read says so, so the answer says "not available" instead of inventing it.
 */
export function renderSummary(facts: ChildFacts): string {
  return [
    `Today is ${weekdayOf(facts.today)}, ${facts.today} (India).`,
    attendanceLine(facts),
    resultLines(facts),
    examLines(facts),
    homeworkLines(facts),
    feeLines(facts),
    timetableLines(facts),
    eventLines(facts),
    starLines(facts),
  ].join('\n');
}

const FEE_QUESTION = 'When is my next fee due?';
const EXAM_QUESTION = 'When is my next exam?';

/** The general questions, the first few that fit the child's data (PRD 7.15: always at least one). */
function generalQuestions(facts: ChildFacts): string[] {
  const questions = ['How is my attendance this month?'];
  if (facts.homework !== null && facts.homework.length > 0)
    questions.push('What homework do I have?');
  if (facts.results !== null && facts.results.length > 0)
    questions.push('Which subject needs more practice?');
  questions.push('What is on my timetable today?');
  return questions;
}

/**
 * Two or three questions to tap (AI-02; PRD 7.15): a fee question only when money is open and an instalment is due,
 * overdue or within a week; an exam question only when an exam starts within a week or is on now; and always at least
 * one general question. Rule-based, so no call to the model.
 */
export function suggestionsOf(facts: ChildFacts): string[] {
  const picked: string[] = [];
  const open = facts.fees?.instalments.filter((i) => i.status !== 'paid') ?? [];
  const feeComing = open.some(
    (i) => i.status !== 'upcoming' || daysBetween(facts.today, i.dueDate) <= COMING_UP_DAYS,
  );
  if (facts.fees?.billed === true && Number(facts.fees.balance) > 0 && feeComing) {
    picked.push(FEE_QUESTION);
  }
  const examComing = (facts.upcomingExams ?? []).some(
    (exam) => daysBetween(facts.today, exam.startDate) <= COMING_UP_DAYS,
  );
  if (examComing) picked.push(EXAM_QUESTION);
  const general = generalQuestions(facts);
  const room = Math.max(1, 3 - picked.length);
  return [...picked, ...general.slice(0, room)].slice(0, 3);
}
