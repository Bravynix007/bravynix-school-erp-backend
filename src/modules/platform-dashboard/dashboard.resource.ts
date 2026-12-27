/**
 * PLT-01: the platform's business numbers (PRD 9.6). Money is a two-decimal
 * string. `activeStudents` counts the students of the active Institutions of active
 * Societies (API design 10.4n).
 * `openAiReports` counts the AI reports no Super Admin has resolved yet (Phase 9).
 */
export interface PlatformDashboard {
  societies: number;
  institutions: number;
  activeStudents: number;
  duesOutstandingAmount: string;
  duesCollectedThisMonthAmount: string;
  duesCollectedLastMonthAmount: string;
  openAiReports: number;
}
