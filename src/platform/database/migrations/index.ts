import type { Migration, MigrationProvider } from 'kysely/migration';
import * as m0001 from './2026_10_23_0001_foundation.js';
import * as m0002 from './2026_10_25_0002_audit_logs.js';
import * as m0003 from './2026_10_25_0003_identity_users_otp.js';
import * as m0004 from './2026_10_25_0004_identity_sessions.js';
import * as m0005 from './2026_10_26_0005_identity_call_scope.js';
import * as m0006 from './2026_10_26_0006_tenancy_core.js';
import * as m0007 from './2026_10_26_0007_identity_mfa.js';
import * as m0008 from './2026_10_26_0008_tenancy_society_code_ci.js';
import * as m0009 from './2026_10_26_0009_identity_login_unlocks.js';
import * as m0010 from './2026_10_27_0010_identity_context_society_name.js';
import * as m0011 from './2026_10_27_0011_tenancy_access_blocks.js';
import * as m0012 from './2026_10_28_0012_billing_price_rates.js';
import * as m0013 from './2026_11_01_0013_platform_idempotency_numbering.js';
import * as m0014 from './2026_11_01_0014_billing_platform_dues.js';
import * as m0015 from './2026_11_02_0015_billing_due_lifecycle.js';
import * as m0016 from './2026_11_02_0016_billing_owner_view.js';
import * as m0017 from './2026_11_02_0017_masters_platform_masters.js';
import * as m0018 from './2026_11_02_0018_academic_years.js';
import * as m0019 from './2026_11_02_0019_subjects.js';
import * as m0020 from './2026_11_02_0020_tenancy_institution_places_classes.js';
import * as m0021 from './2026_11_02_0021_academic_classes_sections.js';
import * as m0022 from './2026_11_08_0022_files.js';
import * as m0023 from './2026_11_08_0023_audit_own_reveals.js';
import * as m0024 from './2026_11_08_0024_people_staff_core.js';
import * as m0025 from './2026_11_08_0025_people_staff_sign_in.js';
import * as m0026 from './2026_11_09_0026_people_staff_elsewhere.js';
import * as m0027 from './2026_11_10_0027_people_staff_access.js';
import * as m0028 from './2026_11_10_0028_people_admin_grants.js';
import * as m0029 from './2026_11_10_0029_people_assignments.js';
import * as m0030 from './2026_11_10_0030_people_identity_documents.js';
import * as m0031 from './2026_11_11_0031_people_students_core.js';
import * as m0032 from './2026_11_11_0032_people_students_lifecycle.js';
import * as m0033 from './2026_11_12_0033_people_student_identities.js';
import * as m0034 from './2026_11_12_0034_people_guardian_links.js';
import * as m0035 from './2026_11_12_0035_people_student_block_documents.js';
import * as m0036 from './2026_11_12_0036_people_student_achievements.js';
import * as m0037 from './2026_11_12_0037_people_student_completed_reason.js';
import * as m0038 from './2026_11_12_0038_people_placement_class_deferrable.js';
import * as m0039 from './2026_11_15_0039_platform_jobs.js';
import * as m0040 from './2026_11_15_0040_people_import_runs.js';
import * as m0041 from './2026_11_16_0041_platform_sweeps.js';
import * as m0042 from './2026_11_16_0042_people_staff_role_staff_id.js';
import * as m0043 from './2026_11_16_0043_people_parent_contexts.js';
import * as m0044 from './2026_11_16_0044_people_parent_files.js';
import * as m0045 from './2026_11_16_0045_notifications_inbox_push.js';
import * as m0046 from './2026_11_16_0046_notifications_fanout.js';
import * as m0047 from './2026_11_16_0047_events_core.js';
import * as m0048 from './2026_11_16_0048_events_parent_read.js';
import * as m0049 from './2026_11_16_0049_timetable_time_slots.js';
import * as m0050 from './2026_11_17_0050_timetable_entries.js';
import * as m0051 from './2026_11_17_0051_attendance_sessions.js';
import * as m0052 from './2026_11_17_0052_attendance_corrections.js';
import * as m0053 from './2026_11_17_0053_attendance_parent_read.js';
import * as m0054 from './2026_11_17_0054_diary_entries.js';
import * as m0055 from './2026_11_23_0055_inbox_target_date.js';
import * as m0056 from './2026_11_23_0056_event_image_file.js';
import * as m0057 from './2026_11_25_0057_exams_grade_bands.js';
import * as m0058 from './2026_11_25_0058_exams_names.js';
import * as m0059 from './2026_11_25_0059_exams_papers.js';
import * as m0060 from './2026_11_29_0060_exams_marks_sheets.js';
import * as m0061 from './2026_11_29_0061_exams_result_publications.js';
import * as m0062 from './2026_11_29_0062_exams_results_parent_read.js';
import * as m0063 from './2026_12_01_0063_fees_structures_accounts.js';
import * as m0064 from './2026_12_01_0064_fees_receipt_number_prefix.js';
import * as m0065 from './2026_12_01_0065_fees_receipt_pdf_parent_read.js';
import * as m0066 from './2026_12_06_0066_fees_left_children.js';
import * as m0067 from './2026_12_07_0067_fees_reminder_sweep.js';
import * as m0068 from './2026_12_07_0068_fees_reminder_students_block.js';
import * as m0069 from './2026_12_07_0069_notification_preferences.js';
import * as m0070 from './2026_12_07_0070_audit_logs_owner_read.js';
import * as m0071 from './2026_12_07_0071_announcements.js';
import * as m0072 from './2026_12_07_0072_notes_checklists.js';
import * as m0073 from './2026_12_07_0073_ad_banners.js';
import * as m0074 from './2026_12_07_0074_admission_enquiries.js';
import * as m0075 from './2026_12_08_0075_section_blocked_function.js';
import * as m0076 from './2026_12_08_0076_section_blocked_guard.js';
import * as m0077 from './2026_12_08_0077_inbox_target_institution_fees.js';
import * as m0078 from './2026_12_08_0078_audit_logs_platform_read.js';
import * as m0079 from './2026_12_14_0079_ai_schema.js';
import * as m0080 from './2026_12_14_0080_ai_question_reservations.js';
import * as m0081 from './2026_12_14_0081_ai_version_triggers.js';
import * as m0082 from './2026_12_14_0082_ai_cap_notices.js';
import * as m0083 from './2026_12_15_0083_tenant_logos.js';
import * as m0084 from './2026_12_23_0084_billing_price_rates_owner_read.js';
import * as m0085 from './2026_12_23_0085_institution_exports.js';
import * as m0086 from './2026_12_23_0086_student_enrolments_by_student.js';
import * as m0087 from './2026_12_23_0087_parent_read_rules.js';
import * as m0088 from './2026_12_24_0088_announcements_platform_messages.js';
import * as m0089 from './2026_12_24_0089_platform_app_versions.js';
import * as m0090 from './2026_12_24_0090_billing_price_rate_removal.js';
import * as m0091 from './2026_12_25_0091_tenancy_society_deletion.js';
import * as m0092 from './2026_12_25_0092_billing_due_payment_proof.js';
import * as m0093 from './2026_12_26_0093_billing_due_receipt.js';
import * as m0094 from './2026_12_26_0094_billing_due_proof_shown.js';
import * as m0095 from './2026_12_26_0095_billing_receipt_contacts.js';
import * as m0096 from './2026_12_26_0096_people_staff_imports.js';
import * as m0097 from './2026_12_27_0097_fees_receipt_settings.js';
import * as m0098 from './2026_12_27_0098_tenancy_head_counts.js';
import * as m0099 from './2026_12_30_0099_ai_answer_parts.js';

/**
 * Every migration, in order. Listed explicitly (not read from disk) so the
 * build is the single source of truth and nothing runs that was not
 * reviewed. Name files `YYYY_MM_DD_NNNN_<module>_<change>.ts`.
 *
 * Migrations only add in the release that needs them; removing or renaming
 * happens in a later release (SDD 16.6).
 */
const migrations: Record<string, Migration> = {
  '2026_10_23_0001_foundation': m0001,
  '2026_10_25_0002_audit_logs': m0002,
  '2026_10_25_0003_identity_users_otp': m0003,
  '2026_10_25_0004_identity_sessions': m0004,
  '2026_10_26_0005_identity_call_scope': m0005,
  '2026_10_26_0006_tenancy_core': m0006,
  '2026_10_26_0007_identity_mfa': m0007,
  '2026_10_26_0008_tenancy_society_code_ci': m0008,
  '2026_10_26_0009_identity_login_unlocks': m0009,
  '2026_10_27_0010_identity_context_society_name': m0010,
  '2026_10_27_0011_tenancy_access_blocks': m0011,
  '2026_10_28_0012_billing_price_rates': m0012,
  '2026_11_01_0013_platform_idempotency_numbering': m0013,
  '2026_11_01_0014_billing_platform_dues': m0014,
  '2026_11_02_0015_billing_due_lifecycle': m0015,
  '2026_11_02_0016_billing_owner_view': m0016,
  '2026_11_02_0017_masters_platform_masters': m0017,
  '2026_11_02_0018_academic_years': m0018,
  '2026_11_02_0019_subjects': m0019,
  '2026_11_02_0020_tenancy_institution_places_classes': m0020,
  '2026_11_02_0021_academic_classes_sections': m0021,
  '2026_11_08_0022_files': m0022,
  '2026_11_08_0023_audit_own_reveals': m0023,
  '2026_11_08_0024_people_staff_core': m0024,
  '2026_11_08_0025_people_staff_sign_in': m0025,
  '2026_11_09_0026_people_staff_elsewhere': m0026,
  '2026_11_10_0027_people_staff_access': m0027,
  '2026_11_10_0028_people_admin_grants': m0028,
  '2026_11_10_0029_people_assignments': m0029,
  '2026_11_10_0030_people_identity_documents': m0030,
  '2026_11_11_0031_people_students_core': m0031,
  '2026_11_11_0032_people_students_lifecycle': m0032,
  '2026_11_12_0033_people_student_identities': m0033,
  '2026_11_12_0034_people_guardian_links': m0034,
  '2026_11_12_0035_people_student_block_documents': m0035,
  '2026_11_12_0036_people_student_achievements': m0036,
  '2026_11_12_0037_people_student_completed_reason': m0037,
  '2026_11_12_0038_people_placement_class_deferrable': m0038,
  '2026_11_15_0039_platform_jobs': m0039,
  '2026_11_15_0040_people_import_runs': m0040,
  '2026_11_16_0041_platform_sweeps': m0041,
  '2026_11_16_0042_people_staff_role_staff_id': m0042,
  '2026_11_16_0043_people_parent_contexts': m0043,
  '2026_11_16_0044_people_parent_files': m0044,
  '2026_11_16_0045_notifications_inbox_push': m0045,
  '2026_11_16_0046_notifications_fanout': m0046,
  '2026_11_16_0047_events_core': m0047,
  '2026_11_16_0048_events_parent_read': m0048,
  '2026_11_16_0049_timetable_time_slots': m0049,
  '2026_11_17_0050_timetable_entries': m0050,
  '2026_11_17_0051_attendance_sessions': m0051,
  '2026_11_17_0052_attendance_corrections': m0052,
  '2026_11_17_0053_attendance_parent_read': m0053,
  '2026_11_17_0054_diary_entries': m0054,
  '2026_11_23_0055_inbox_target_date': m0055,
  '2026_11_23_0056_event_image_file': m0056,
  '2026_11_25_0057_exams_grade_bands': m0057,
  '2026_11_25_0058_exams_names': m0058,
  '2026_11_25_0059_exams_papers': m0059,
  '2026_11_29_0060_exams_marks_sheets': m0060,
  '2026_11_29_0061_exams_result_publications': m0061,
  '2026_11_29_0062_exams_results_parent_read': m0062,
  '2026_12_01_0063_fees_structures_accounts': m0063,
  '2026_12_01_0064_fees_receipt_number_prefix': m0064,
  '2026_12_01_0065_fees_receipt_pdf_parent_read': m0065,
  '2026_12_06_0066_fees_left_children': m0066,
  '2026_12_07_0067_fees_reminder_sweep': m0067,
  '2026_12_07_0068_fees_reminder_students_block': m0068,
  '2026_12_07_0069_notification_preferences': m0069,
  '2026_12_07_0070_audit_logs_owner_read': m0070,
  '2026_12_07_0071_announcements': m0071,
  '2026_12_07_0072_notes_checklists': m0072,
  '2026_12_07_0073_ad_banners': m0073,
  '2026_12_07_0074_admission_enquiries': m0074,
  '2026_12_08_0075_section_blocked_function': m0075,
  '2026_12_08_0076_section_blocked_guard': m0076,
  '2026_12_08_0077_inbox_target_institution_fees': m0077,
  '2026_12_08_0078_audit_logs_platform_read': m0078,
  '2026_12_14_0079_ai_schema': m0079,
  '2026_12_14_0080_ai_question_reservations': m0080,
  '2026_12_14_0081_ai_version_triggers': m0081,
  '2026_12_14_0082_ai_cap_notices': m0082,
  '2026_12_15_0083_tenant_logos': m0083,
  '2026_12_23_0084_billing_price_rates_owner_read': m0084,
  '2026_12_23_0085_institution_exports': m0085,
  '2026_12_23_0086_student_enrolments_by_student': m0086,
  '2026_12_23_0087_parent_read_rules': m0087,
  '2026_12_24_0088_announcements_platform_messages': m0088,
  '2026_12_24_0089_platform_app_versions': m0089,
  '2026_12_24_0090_billing_price_rate_removal': m0090,
  '2026_12_25_0091_tenancy_society_deletion': m0091,
  '2026_12_25_0092_billing_due_payment_proof': m0092,
  '2026_12_26_0093_billing_due_receipt': m0093,
  '2026_12_26_0094_billing_due_proof_shown': m0094,
  '2026_12_26_0095_billing_receipt_contacts': m0095,
  '2026_12_26_0096_people_staff_imports': m0096,
  '2026_12_27_0097_fees_receipt_settings': m0097,
  '2026_12_27_0098_tenancy_head_counts': m0098,
  '2026_12_30_0099_ai_answer_parts': m0099,
};

export const migrationProvider: MigrationProvider = {
  getMigrations: () => Promise.resolve(migrations),
};
