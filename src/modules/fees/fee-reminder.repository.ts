import { Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import { DatabaseService, type Tx } from '../../platform/database/index.js';

/** An Institution with an unpaid instalment in the window of a sweep. */
export interface RemindableInstitution {
  societyId: string;
  institutionId: string;
}

/** An unpaid instalment of an active account, with the enrolment it bills. */
export interface UnpaidInstalmentRow {
  societyId: string;
  institutionId: string;
  feeAccountId: string;
  instalmentNo: number;
  dueDate: string;
  studentEnrolmentId: string;
}

/** What the daily fee sweep reads (PRD 8.6). */
@Injectable()
export class FeeReminderRepository {
  constructor(private readonly database: DatabaseService) {}

  /**
   * The Institutions that have an unpaid instalment due from `from` to `through`, found outside any tenant through the
   * maintenance function (migration 0067): the sweep has no Institution to ask under.
   */
  async institutions(from: string, through: string): Promise<RemindableInstitution[]> {
    const { rows } = await sql<{ society_id: string; institution_id: string }>`
      select * from maintenance.fee_reminder_institutions(${from}::date, ${through}::date)
    `.execute(this.database.db);
    return rows.map((row) => ({ societyId: row.society_id, institutionId: row.institution_id }));
  }

  /** The unpaid instalments of active accounts due from `from` to `through`, oldest first. */
  async unpaid(tx: Tx, from: string, through: string): Promise<UnpaidInstalmentRow[]> {
    const rows = await tx
      .selectFrom('student_fee_instalments as i')
      .innerJoin('student_fee_accounts as a', 'a.id', 'i.fee_account_id')
      .select([
        'i.society_id',
        'i.institution_id',
        'i.fee_account_id',
        'i.instalment_no',
        'i.due_date',
        'a.student_enrolment_id',
      ])
      .whereRef('i.amount_paid', '<', 'i.amount_due')
      .where('i.due_date', '>=', from)
      .where('i.due_date', '<=', through)
      .where('a.account_status', '=', 1)
      .orderBy('i.due_date')
      .orderBy('i.fee_account_id')
      .orderBy('i.instalment_no')
      .execute();
    return rows.map((row) => ({
      societyId: row.society_id,
      institutionId: row.institution_id,
      feeAccountId: row.fee_account_id,
      instalmentNo: row.instalment_no,
      dueDate: row.due_date,
      studentEnrolmentId: row.student_enrolment_id,
    }));
  }

  /** How many students of the Institution have an unpaid instalment due before `today`, on an active account. */
  async overdueStudents(tx: Tx, today: string): Promise<number> {
    const row = await tx
      .selectFrom('student_fee_instalments as i')
      .innerJoin('student_fee_accounts as a', 'a.id', 'i.fee_account_id')
      .select((eb) => eb.fn.count('a.student_enrolment_id').distinct().as('students'))
      .whereRef('i.amount_paid', '<', 'i.amount_due')
      .where('i.due_date', '<', today)
      .where('a.account_status', '=', 1)
      .executeTakeFirstOrThrow();
    return Number(row.students);
  }
}
