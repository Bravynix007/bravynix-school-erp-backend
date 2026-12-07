import { Injectable } from '@nestjs/common';
import { sql, type Selectable, type Updateable } from 'kysely';
import { containsPattern, type SortKey } from '../../common/pagination/pagination.js';
import type { Tx } from '../../platform/database/index.js';
import type { AdmissionEnquiriesTable } from './admissions.tables.js';

export type EnquiryRow = Selectable<AdmissionEnquiriesTable>;
export type EnquiryChanges = Updateable<AdmissionEnquiriesTable>;
export type NewEnquiry = Omit<
  EnquiryRow,
  | 'created_at'
  | 'updated_at'
  | 'version'
  | 'status'
  | 'enquiry_status'
  | 'converted_student_id'
  | 'converted_at'
> & { enquiry_status?: number };

/** An enquiry with the names it shows: the class asked for and the assigned staff member. */
export interface EnquiryView extends EnquiryRow {
  class_name: string;
  staff_first_name: string | null;
  staff_last_name: string | null;
}

export const ENQUIRY_SORT_FIELDS = ['createdAt', 'followUpDate', 'enquiryNo', 'name'] as const;
export type EnquirySortField = (typeof ENQUIRY_SORT_FIELDS)[number];

const SORT_COLUMN: Record<EnquirySortField, string> = {
  createdAt: 'e.created_at',
  followUpDate: 'e.follow_up_date',
  enquiryNo: 'e.enquiry_no',
  name: 'e.student_first_name',
};

export interface EnquiryFilter {
  institutionIds: readonly string[];
  academicYearId?: string;
  statuses?: readonly number[];
  q?: string;
  /** Only enquiries with a follow-up date on or before this day. */
  followUpBy?: string;
}

/** An open enquiry whose follow-up falls on a day, with the person who is to be told. */
export interface DueFollowUp {
  enquiryId: string;
  societyId: string;
  institutionId: string;
  studentName: string;
  staffUserId: string;
}

@Injectable()
export class EnquiryRepository {
  /** The active or deactivated row; `lock` takes it for the change about to be made. */
  find(tx: Tx, id: string, lock = false): Promise<EnquiryRow | undefined> {
    let query = tx.selectFrom('admission_enquiries').selectAll().where('id', '=', id);
    if (lock) query = query.forUpdate();
    return query.executeTakeFirst();
  }

  async insert(tx: Tx, row: NewEnquiry & Record<string, unknown>): Promise<EnquiryRow> {
    return tx
      .insertInto('admission_enquiries')
      .values(row as never)
      .returningAll()
      .executeTakeFirstOrThrow();
  }

  update(tx: Tx, id: string, changes: EnquiryChanges): Promise<EnquiryRow> {
    return tx
      .updateTable('admission_enquiries')
      .set(changes)
      .where('id', '=', id)
      .returningAll()
      .executeTakeFirstOrThrow();
  }

  /** Links the student an admitted enquiry became; the check constraint holds it to status 5. */
  markConverted(tx: Tx, id: string, studentId: string, now: Date, by: string): Promise<EnquiryRow> {
    return this.update(tx, id, {
      converted_student_id: studentId,
      converted_at: now,
      updated_by: by,
    });
  }

  /** The enquiries with the class and staff member they name, before anything is selected. */
  private joined(tx: Tx) {
    return tx
      .selectFrom('admission_enquiries as e')
      .innerJoin('classes as c', 'c.id', 'e.admission_for_class_id')
      .leftJoin('staff_members as s', 's.id', 'e.assigned_staff_member_id');
  }

  private viewed(tx: Tx) {
    return this.joined(tx)
      .selectAll('e')
      .select([
        'c.display_name as class_name',
        's.first_name as staff_first_name',
        's.last_name as staff_last_name',
      ]);
  }

  /** One active enquiry with its names; the policies hide what the caller may not read. */
  async get(tx: Tx, id: string): Promise<EnquiryView | undefined> {
    return this.viewed(tx).where('e.id', '=', id).where('e.status', '=', 1).executeTakeFirst();
  }

  private filtered(tx: Tx, filter: EnquiryFilter) {
    let query = this.joined(tx)
      .where('e.status', '=', 1)
      .where('e.institution_id', 'in', filter.institutionIds);
    if (filter.academicYearId)
      query = query.where('e.academic_year_id', '=', filter.academicYearId);
    if (filter.statuses) query = query.where('e.enquiry_status', 'in', filter.statuses);
    if (filter.followUpBy) query = query.where('e.follow_up_date', '<=', filter.followUpBy);
    if (filter.q) {
      const pattern = containsPattern(filter.q.toLowerCase());
      query = query.where((eb) =>
        eb.or([
          eb(
            sql`lower(e.student_first_name || ' ' || coalesce(e.student_last_name, ''))`,
            'like',
            pattern,
          ),
          eb(sql`lower(e.enquiry_no)`, 'like', pattern),
          eb('e.student_phone', 'like', pattern),
        ]),
      );
    }
    return query;
  }

  /** One page of ADM-01, with the total. */
  async page(
    tx: Tx,
    filter: EnquiryFilter,
    sort: readonly SortKey<EnquirySortField>[],
    limit: number,
    offset: number,
  ): Promise<{ rows: EnquiryView[]; total: number }> {
    if (filter.institutionIds.length === 0 || filter.statuses?.length === 0) {
      return { rows: [], total: 0 };
    }
    let query = this.filtered(tx, filter)
      .selectAll('e')
      .select([
        'c.display_name as class_name',
        's.first_name as staff_first_name',
        's.last_name as staff_last_name',
      ]);
    // A missing follow-up date sorts last in either direction.
    for (const key of sort) {
      query = query.orderBy(sql.ref(SORT_COLUMN[key.field]), (order) =>
        key.direction === 'asc' ? order.asc().nullsLast() : order.desc().nullsLast(),
      );
    }
    const rows = await query.orderBy('e.id').limit(limit).offset(offset).execute();
    const counted = await this.filtered(tx, filter)
      .select((eb) => eb.fn.countAll<number>().as('total'))
      .executeTakeFirstOrThrow();
    return { rows, total: Number(counted.total) };
  }

  /** The open enquiries with an assigned staff member whose follow-up date is `day` (the daily reminder). */
  async dueOn(tx: Tx, day: string): Promise<DueFollowUp[]> {
    const rows = await tx
      .selectFrom('admission_enquiries as e')
      .innerJoin('staff_members as s', 's.id', 'e.assigned_staff_member_id')
      .select([
        'e.id',
        'e.society_id',
        'e.institution_id',
        'e.student_first_name',
        'e.student_last_name',
        's.user_id',
      ])
      .where('e.status', '=', 1)
      .where('e.enquiry_status', 'in', [1, 2, 3, 4])
      .where('e.follow_up_date', '=', day)
      .where('s.status', '=', 1)
      .orderBy('e.id')
      .execute();
    return rows.map((row) => ({
      enquiryId: row.id,
      societyId: row.society_id,
      institutionId: row.institution_id,
      studentName: [row.student_first_name, row.student_last_name].filter(Boolean).join(' '),
      staffUserId: row.user_id,
    }));
  }
}
