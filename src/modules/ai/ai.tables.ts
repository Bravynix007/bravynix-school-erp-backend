import type { ColumnType, Generated } from 'kysely';
import type { AiAnswerPart } from './ai-answer.js';

/** The AI module adds its tables to `Database` here, so the platform layer never imports a module (SDD 9.3 rule 2). */
declare module '../../platform/database/schema.js' {
  interface Database {
    ai_chat_messages: AiChatMessagesTable;
    ai_reports: AiReportsTable;
    ai_usage_daily: AiUsageDailyTable;
    ai_usage_events: AiUsageEventsTable;
    ai_institution_settings: AiInstitutionSettingsTable;
  }
}

/**
 * Kysely type of `ai_chat_messages` (DDD 9.11): today's chat of one parent account about one child, partitioned by the
 * India date and dropped whole at midnight. Written once, never updated.
 */
export interface AiChatMessagesTable {
  id: Generated<string>;
  /** The India date of `created_at`; the partition key. */
  chat_date: string;
  created_at: ColumnType<Date, Date | undefined, never>;
  society_id: string;
  institution_id: string;
  student_id: string;
  user_id: string;
  /** 1 User, 2 Assistant. */
  sender: number;
  /** The words; for an answer in parts, their plain form. */
  content: string;
  /** On an assistant row of a learning answer: what the app draws (`ai-answer.ts`). */
  parts: ColumnType<AiAnswerPart[] | null, string | undefined, never>;
  /** On assistant rows. */
  input_tokens: number | null;
  output_tokens: number | null;
}

/** Kysely type of `ai_reports` (DDD 9.11): a reported answer. Only Super Admin changes the status. */
export interface AiReportsTable {
  id: Generated<string>;
  created_at: ColumnType<Date, Date | undefined, never>;
  created_by: string | null;
  updated_at: ColumnType<Date, never, Date>;
  updated_by: string | null;
  version: Generated<number>;
  society_id: string;
  institution_id: string;
  student_id: string;
  reporter_user_id: string;
  /** No foreign key: the message is dropped at midnight. */
  reported_message_id: string | null;
  /** Copy of the answer; emptied when the report is resolved. */
  reported_answer: string | null;
  /** The day's messages up to the answer; emptied when the report is resolved. */
  chat_copy: ColumnType<unknown, string | null, string | null>;
  chat_purged_at: Date | null;
  /** 1 Wrong answer, 2 Suspicious or unsafe, 3 Other. */
  reason: number;
  comment: string | null;
  /** 1 New, 2 In review, 3 Resolved. */
  report_status: Generated<number>;
  resolution_note: string | null;
  status_changed_at: Date | null;
  status_changed_by: string | null;
}

/** Kysely type of `ai_usage_daily` (DDD 9.11): one row per Institution per India day, added to on every call. */
export interface AiUsageDailyTable {
  /** `YYYY-MM-DD`. */
  usage_date: string;
  institution_id: string;
  society_id: string;
  question_count: Generated<number>;
  /** bigint columns come back as strings. */
  input_tokens: ColumnType<string, number | string | undefined, number | string>;
  output_tokens: ColumnType<string, number | string | undefined, number | string>;
  /** numeric comes back as a string. */
  estimated_cost_inr: ColumnType<string, number | string | undefined, number | string>;
}

/** Kysely type of `ai_usage_events` (DDD 9.11): one row per call to the model, with no text. Insert-only. */
export interface AiUsageEventsTable {
  id: Generated<string>;
  created_at: ColumnType<Date, Date | undefined, never>;
  society_id: string;
  institution_id: string;
  student_id: string;
  user_id: string;
  model: string;
  prompt_version: number;
  input_tokens: Generated<number>;
  output_tokens: Generated<number>;
  estimated_cost_inr: ColumnType<string, number | string | undefined, never>;
  /** 1 Answered, 2 Failed, 3 Cancelled by the phone. */
  call_outcome: number;
}

/** Kysely type of `ai_institution_settings` (DDD 9.11): the switch and the monthly cap; no row means the defaults. */
export interface AiInstitutionSettingsTable {
  institution_id: string;
  society_id: string;
  created_at: ColumnType<Date, Date | undefined, never>;
  created_by: string | null;
  updated_at: ColumnType<Date, never, Date>;
  updated_by: string | null;
  version: Generated<number>;
  ai_enabled: Generated<boolean>;
  /** 0 to 1,000,000; null is the platform default. */
  monthly_question_cap: number | null;
}
