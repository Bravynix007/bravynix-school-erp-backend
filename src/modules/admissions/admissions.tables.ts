import type { ColumnType, Generated } from 'kysely';

/** A business module adds its tables to `Database` here, so the platform layer never imports a module (SDD 9.3 rule 2). */
declare module '../../platform/database/schema.js' {
  interface Database {
    admission_enquiries: AdmissionEnquiriesTable;
  }
}

/** Kysely type of `admission_enquiries` (DDD 9.8): a prospective student and the follow-up of the enquiry. Deactivated (`status` 0), never deleted. */
export interface AdmissionEnquiriesTable {
  id: Generated<string>;
  created_at: ColumnType<Date, Date | undefined, never>;
  created_by: string | null;
  updated_at: ColumnType<Date, never, Date>;
  updated_by: string | null;
  version: Generated<number>;
  /** 1 active, 0 deactivated. */
  status: Generated<number>;
  society_id: string;
  institution_id: string;
  academic_year_id: string;
  /** `ENQ/2026-27/0012`, unique in the Institution. */
  enquiry_no: string;
  student_first_name: string;
  student_last_name: string | null;
  admission_for_class_id: string;
  student_country_code: string;
  student_phone: string;
  email: string;
  /** 1 Male, 2 Female, 3 Other. */
  gender: number | null;
  /** `YYYY-MM-DD`. */
  date_of_birth: string | null;
  father_name: string | null;
  mother_name: string | null;
  father_phone: string | null;
  mother_phone: string | null;
  alternate_contact_number: string | null;
  father_occupation: string | null;
  mother_occupation: string | null;
  residential_address: string | null;
  previous_school_name: string | null;
  /** 1 Walk-in, 2 Phone call, 3 Reference, 4 Newspaper, 5 Pamphlet, 6 Hoarding, 7 Website, 8 Social media, 9 Other. */
  enquiry_source: number | null;
  enquiry_source_detail: string | null;
  /** 1 New, 2 Follow up, 3 Visited, 4 Interested, 5 Admitted, 6 Not interested, 7 Closed. */
  enquiry_status: Generated<number>;
  /** `YYYY-MM-DD`. */
  follow_up_date: string | null;
  remarks: string | null;
  assigned_staff_member_id: string | null;
  /** Set only with status 5, by STU-02 `fromEnquiryId`. */
  converted_student_id: string | null;
  converted_at: Date | null;
}
