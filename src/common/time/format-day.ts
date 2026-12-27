const ENGLISH_MONTHS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
];

/** A date (`YYYY-MM-DD`) as a notice shows it: `22 Dec 2026`, with the month from `months` (January first). */
export function formatDay(date: string, months: readonly string[] = ENGLISH_MONTHS): string {
  const [year, month, day] = date.split('-');
  return `${Number(day).toString()} ${months[Number(month) - 1]!} ${year!}`;
}
