import { Injectable } from '@nestjs/common';
import { sql, type Insertable, type Selectable, type Updateable } from 'kysely';
import type { Tx } from '../../platform/database/index.js';
import type { AttendanceExceptionsTable, AttendanceSessionsTable } from './attendance.tables.js';

export type SessionRow = Selectable<AttendanceSessionsTable>;
export type NewSession = Insertable<AttendanceSessionsTable>;
export type ExceptionRow = Selectable<AttendanceExceptionsTable>;
export type NewException = Insertable<AttendanceExceptionsTable>;
export type SessionChanges = Updateable<AttendanceSessionsTable>;

/** What ATT-03 asks for: a section's session, or every section of an Institution's, on one date. */
export interface SessionFilter {
  date: string;
  sectionId?: string;
  institutionId?: string;
}

/** Queries on `attendance_sessions` and `attendance_exceptions`; each runs in the caller's transaction, under row-level security. */
@Injectable()
export class AttendanceRepository {
  /** The active session of the section on the date, if one was submitted. */
  findActive(tx: Tx, sectionId: string, date: string): Promise<SessionRow | undefined> {
    return tx
      .selectFrom('attendance_sessions')
      .selectAll()
      .where('section_id', '=', sectionId)
      .where('attendance_date', '=', date)
      .where('status', '=', 1)
      .executeTakeFirst();
  }

  /**
   * What the active sessions of the Institution add up to on each day from `from` to `to`: the roster, and those who
   * attended (Present and Late, and half of Half day). A day with no session has no row.
   */
  async dayTotals(
    tx: Tx,
    institutionId: string,
    from: string,
    to: string,
  ): Promise<{ date: string; roster: number; attended: number }[]> {
    const rows = await tx
      .selectFrom('attendance_sessions')
      .select([
        'attendance_date as date',
        sql<string>`sum(roster_count)`.as('roster'),
        sql<string>`sum(present_count + late_count + half_day_count / 2.0)`.as('attended'),
      ])
      .where('institution_id', '=', institutionId)
      .where('status', '=', 1)
      .where('attendance_date', '>=', from)
      .where('attendance_date', '<=', to)
      .groupBy('attendance_date')
      .orderBy('attendance_date')
      .execute();
    return rows.map((row) => ({
      date: row.date,
      roster: Number(row.roster),
      attended: Number(row.attended),
    }));
  }

  /**
   * Holds the section's register until the transaction ends. A submit (ATT-02) and a move out of the section (STU-08)
   * both take it before they read, so the one that comes second sees what the first wrote: the submit then counts the
   * roster without the student, or the move sees the register taken (QA B6 D1, two requests at once).
   */
  async lockRegister(tx: Tx, sectionId: string): Promise<void> {
    await sql`select pg_advisory_xact_lock(hashtextextended(${`attendance-register:${sectionId}`}, 0))`.execute(
      tx,
    );
  }

  /**
   * The latest day on or after `from` on which the section's attendance was taken (an active session) after `placedAt`,
   * the time a student was placed in the section: the student was on that session's roster (DDD 13.2). The stored time
   * keeps microseconds and `placedAt` milliseconds, so the stored time is cut to milliseconds as the roster does.
   */
  async latestTakenDay(
    tx: Tx,
    sectionId: string,
    from: string,
    placedAt: Date,
  ): Promise<string | undefined> {
    const row = await tx
      .selectFrom('attendance_sessions')
      .select((eb) => eb.fn.max('attendance_date').as('day'))
      .where('section_id', '=', sectionId)
      .where('status', '=', 1)
      .where('attendance_date', '>=', from)
      .where(sql`date_trunc('milliseconds', submitted_at)`, '>=', placedAt)
      .executeTakeFirst();
    return row?.day ?? undefined;
  }

  find(tx: Tx, id: string): Promise<SessionRow | undefined> {
    return tx
      .selectFrom('attendance_sessions')
      .selectAll()
      .where('id', '=', id)
      .where('status', '=', 1)
      .executeTakeFirst();
  }

  /** The active sessions of the filter, by section. */
  list(tx: Tx, filter: SessionFilter): Promise<SessionRow[]> {
    return tx
      .selectFrom('attendance_sessions')
      .selectAll()
      .where('attendance_date', '=', filter.date)
      .where('status', '=', 1)
      .$if(filter.sectionId !== undefined, (query) =>
        query.where('section_id', '=', filter.sectionId!),
      )
      .$if(filter.institutionId !== undefined, (query) =>
        query.where('institution_id', '=', filter.institutionId!),
      )
      .orderBy('submitted_at')
      .orderBy('id')
      .execute();
  }

  /** The session whatever its status, so a voided one can be told from one that is not there. */
  findAny(tx: Tx, id: string): Promise<SessionRow | undefined> {
    return tx.selectFrom('attendance_sessions').selectAll().where('id', '=', id).executeTakeFirst();
  }

  /** The session whatever its status, held until the transaction ends so two corrections take turns. */
  lockAny(tx: Tx, id: string): Promise<SessionRow | undefined> {
    return tx
      .selectFrom('attendance_sessions')
      .selectAll()
      .where('id', '=', id)
      .forUpdate()
      .executeTakeFirst();
  }

  update(tx: Tx, id: string, changes: SessionChanges): Promise<SessionRow> {
    return tx
      .updateTable('attendance_sessions')
      .set(changes)
      .where('id', '=', id)
      .returningAll()
      .executeTakeFirstOrThrow();
  }

  insert(tx: Tx, values: NewSession): Promise<SessionRow> {
    return tx
      .insertInto('attendance_sessions')
      .values(values)
      .returningAll()
      .executeTakeFirstOrThrow();
  }

  async insertExceptions(tx: Tx, rows: readonly NewException[]): Promise<void> {
    if (rows.length === 0) return;
    await tx
      .insertInto('attendance_exceptions')
      .values([...rows])
      .execute();
  }

  /** The active sessions of these sections with a day from `from` to `to`, as a student's calendar reads them. */
  async sessionsOfSections(
    tx: Tx,
    sectionIds: readonly string[],
    from: string,
    to: string,
  ): Promise<
    {
      id: string;
      sectionId: string;
      attendanceDate: string;
      submittedAt: Date;
      submittedBy: string;
      lastCorrectedAt: Date | null;
    }[]
  > {
    if (sectionIds.length === 0) return [];
    return tx
      .selectFrom('attendance_sessions')
      .select([
        'id',
        'section_id as sectionId',
        'attendance_date as attendanceDate',
        'submitted_at as submittedAt',
        'submitted_by as submittedBy',
        'last_corrected_at as lastCorrectedAt',
      ])
      .where('section_id', 'in', [...sectionIds])
      .where('attendance_date', '>=', from)
      .where('attendance_date', '<=', to)
      .where('status', '=', 1)
      .execute();
  }

  /**
   * The marks of these enrolments from `from` to `to` that belong to an active session, by date: what each was marked
   * when not Present. A voided session's marks stay in the table and are left out.
   */
  async marksOfEnrolments(
    tx: Tx,
    enrolmentIds: readonly string[],
    from: string,
    to: string,
  ): Promise<{ studentEnrolmentId: string; attendanceDate: string; attendanceStatus: number }[]> {
    if (enrolmentIds.length === 0) return [];
    return tx
      .selectFrom('attendance_exceptions as x')
      .innerJoin('attendance_sessions as s', (join) =>
        join
          .onRef('s.id', '=', 'x.attendance_session_id')
          .onRef('s.attendance_date', '=', 'x.attendance_date'),
      )
      .select([
        'x.student_enrolment_id as studentEnrolmentId',
        'x.attendance_date as attendanceDate',
        'x.attendance_status as attendanceStatus',
      ])
      .where('x.student_enrolment_id', 'in', [...enrolmentIds])
      .where('x.attendance_date', '>=', from)
      .where('x.attendance_date', '<=', to)
      .where('s.status', '=', 1)
      .execute();
  }

  /** Changes the mark of one student in a session. */
  async setStatus(
    tx: Tx,
    sessionId: string,
    date: string,
    enrolmentId: string,
    status: number,
    correction: { at: Date; by: string },
  ): Promise<void> {
    await tx
      .updateTable('attendance_exceptions')
      .set({ attendance_status: status, corrected_at: correction.at, corrected_by: correction.by })
      .where('attendance_session_id', '=', sessionId)
      .where('attendance_date', '=', date)
      .where('student_enrolment_id', '=', enrolmentId)
      .execute();
  }

  /** Takes students back to Present: their exceptions go. */
  async removeExceptions(
    tx: Tx,
    sessionId: string,
    date: string,
    enrolmentIds: readonly string[],
  ): Promise<void> {
    if (enrolmentIds.length === 0) return;
    await tx
      .deleteFrom('attendance_exceptions')
      .where('attendance_session_id', '=', sessionId)
      .where('attendance_date', '=', date)
      .where('student_enrolment_id', 'in', [...enrolmentIds])
      .execute();
  }

  /** The marks of a session, by the order they were sent in (the enrolment ID breaks ties). */
  exceptionsOf(tx: Tx, sessionId: string, date: string): Promise<ExceptionRow[]> {
    return tx
      .selectFrom('attendance_exceptions')
      .selectAll()
      .where('attendance_session_id', '=', sessionId)
      .where('attendance_date', '=', date)
      .orderBy('attendance_status')
      .orderBy('student_enrolment_id')
      .execute();
  }
}
