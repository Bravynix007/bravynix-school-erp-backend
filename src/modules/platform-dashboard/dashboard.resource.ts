/**
 * PLT-01: the platform's business numbers (PRD 9.6). Money is a two-decimal
 * string. `activeStudents` is `null` until the module that holds it exists (People
 * in Phase 4), so a screen says "not available yet" and never shows a made-up zero.
 * `openAiReports` counts the AI reports no Super Admin has resolved yet (Phase 9).
 */
export interface PlatformDashboard {
  societies: number;
  institutions: number;
  activeStudents: number | null;
  duesOutstandingAmount: string;
  duesCollectedThisMonthAmount: string;
  duesCollectedLastMonthAmount: string;
  openAiReports: number;
}
