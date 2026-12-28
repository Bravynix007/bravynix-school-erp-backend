/**
 * How many active students, and how many active teachers and staff whose home it is, an Institution has, or a
 * Society across its active Institutions (API design 10.4n). The people HOME-01 counts.
 */
export interface HeadCounts {
  activeStudents: number;
  activeStaff: number;
}

export function totalHeadCounts(counts: readonly HeadCounts[]): HeadCounts {
  return counts.reduce<HeadCounts>(
    (total, one) => ({
      activeStudents: total.activeStudents + one.activeStudents,
      activeStaff: total.activeStaff + one.activeStaff,
    }),
    { activeStudents: 0, activeStaff: 0 },
  );
}
