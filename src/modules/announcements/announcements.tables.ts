import type { ColumnType } from 'kysely';

/** A business module adds its tables to `Database` here, so the platform layer never imports a module (SDD 9.3 rule 2). */
declare module '../../platform/database/schema.js' {
  interface Database {
    announcements: AnnouncementsTable;
    platform_messages: PlatformMessagesTable;
  }
}

/** Kysely type of `announcements` (DDD 9.8): a one-way message from an admin or a teacher, written once. */
export interface AnnouncementsTable {
  id: string;
  created_at: ColumnType<Date, Date | undefined, never>;
  created_by: string;
  society_id: string;
  /** Empty for an Owner's message to every Institution of the Society. */
  institution_id: string | null;
  /** 2 Society Owner, 3 Institution Admin, 4 Teacher / Staff. */
  sender_role_code: number;
  sender_display_name: string;
  /** 1 All, 2 Only teachers, 3 Only students, 4 Students of one section, 5 One student, 6 One staff member. */
  audience_type: number;
  target_section_id: string | null;
  target_student_id: string | null;
  target_staff_member_id: string | null;
  title: string;
  body: string;
  recipient_count: number;
}

/** Kysely type of `platform_messages` (DDD 9.8): a Super Admin's message to every school, written once. */
export interface PlatformMessagesTable {
  id: string;
  created_at: ColumnType<Date, Date | undefined, never>;
  created_by: string;
  /** 1 Society Owners, 2 all staff, 3 everyone including parents. */
  audience_type: number;
  title: string;
  body: string;
  recipient_count: number;
}
