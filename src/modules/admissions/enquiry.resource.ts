import {
  authorStamps,
  type AuthorRef,
  type AuthorStamps,
} from '../../common/http/author-stamps.js';
import type { EnquiryView } from './enquiry.repository.js';
import { canConvert } from './enquiry.rules.js';

/** One enquiry as an admin or its assigned staff member reads it (API design 10.29, PRD 7.13). */
export interface EnquiryResource extends AuthorStamps {
  id: string;
  enquiryNo: string;
  institutionId: string;
  academicYearId: string;
  studentFirstName: string;
  studentLastName: string | null;
  class: { id: string; name: string };
  studentPhone: { countryCode: string; number: string };
  email: string;
  gender: number | null;
  dateOfBirth: string | null;
  fatherName: string | null;
  motherName: string | null;
  fatherPhone: string | null;
  motherPhone: string | null;
  alternateContactNumber: string | null;
  fatherOccupation: string | null;
  motherOccupation: string | null;
  residentialAddress: string | null;
  previousSchoolName: string | null;
  enquirySource: number | null;
  enquirySourceDetail: string | null;
  enquiryStatus: number;
  followUpDate: string | null;
  remarks: string | null;
  assignedStaff: { id: string; name: string } | null;
  convertedStudentId: string | null;
  convertedAt: string | null;
  /** Whether Convert to student is offered: Admitted and not converted yet. */
  canConvert: boolean;
  status: number;
  version: number;
}

export function enquiryResource(
  row: EnquiryView,
  people: ReadonlyMap<string, AuthorRef>,
): EnquiryResource {
  return {
    id: row.id,
    enquiryNo: row.enquiry_no,
    institutionId: row.institution_id,
    academicYearId: row.academic_year_id,
    studentFirstName: row.student_first_name,
    studentLastName: row.student_last_name,
    class: { id: row.admission_for_class_id, name: row.class_name },
    studentPhone: { countryCode: row.student_country_code, number: row.student_phone },
    email: row.email,
    gender: row.gender,
    dateOfBirth: row.date_of_birth,
    fatherName: row.father_name,
    motherName: row.mother_name,
    fatherPhone: row.father_phone,
    motherPhone: row.mother_phone,
    alternateContactNumber: row.alternate_contact_number,
    fatherOccupation: row.father_occupation,
    motherOccupation: row.mother_occupation,
    residentialAddress: row.residential_address,
    previousSchoolName: row.previous_school_name,
    enquirySource: row.enquiry_source,
    enquirySourceDetail: row.enquiry_source_detail,
    enquiryStatus: row.enquiry_status,
    followUpDate: row.follow_up_date,
    remarks: row.remarks,
    assignedStaff:
      row.assigned_staff_member_id === null
        ? null
        : {
            id: row.assigned_staff_member_id,
            name: [row.staff_first_name, row.staff_last_name].filter(Boolean).join(' '),
          },
    convertedStudentId: row.converted_student_id,
    convertedAt: row.converted_at?.toISOString() ?? null,
    canConvert: canConvert(row),
    status: row.status,
    version: row.version,
    ...authorStamps(row, people),
  };
}

/** An enquiry as a card of the home screen: who, for which class, where it stands and when to follow up (API design 10.27). */
export interface EnquiryCard {
  id: string;
  enquiryNo: string;
  studentName: string;
  className: string;
  enquiryStatus: number;
  followUpDate: string | null;
  assignedStaff: { id: string; name: string } | null;
  createdAt: string;
}

/** The admissions an Owner or an Admin sees on the home screen. */
export interface EnquiryOverview {
  /** Open enquiries (status 1 to 4). */
  pendingCount: number;
  /** Up to 3 open enquiries whose follow-up date is today or earlier, the oldest date first. */
  actionRequired: EnquiryCard[];
  /** The 3 made last, newest first. */
  recent: EnquiryCard[];
}

/** How the open enquiries stand, for the Owner's and the Admin's chart. */
export interface AdmissionsSplit {
  /** Enquiries not yet followed up (status 1 New). */
  newEnquiries: number;
  /** Enquiries whose family has visited (status 3 Visited). */
  visited: number;
  /** Open enquiries (status 1 to 4) whose follow-up date is today or earlier. */
  followUpsDue: number;
}

export function enquiryCard(row: EnquiryView): EnquiryCard {
  return {
    id: row.id,
    enquiryNo: row.enquiry_no,
    studentName: [row.student_first_name, row.student_last_name].filter(Boolean).join(' '),
    className: row.class_name,
    enquiryStatus: row.enquiry_status,
    followUpDate: row.follow_up_date,
    assignedStaff:
      row.assigned_staff_member_id === null
        ? null
        : {
            id: row.assigned_staff_member_id,
            name: [row.staff_first_name, row.staff_last_name].filter(Boolean).join(' '),
          },
    createdAt: row.created_at.toISOString(),
  };
}
