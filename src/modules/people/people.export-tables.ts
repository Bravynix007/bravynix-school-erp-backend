import { Injectable, type OnModuleInit } from '@nestjs/common';
import { sql, type RawBuilder, type SqlBool } from 'kysely';
import {
  ExportRegistry,
  type ExportReveal,
  type ExportScope,
} from '../../platform/exports/index.js';
import { IdentityNumbers, type IdentityTable } from '../../platform/identity-numbers/index.js';

/** The staff of a Society who work at the Institution: those it is home to and those it lists. */
const staffAt = (scope: ExportScope): RawBuilder<SqlBool> => sql<boolean>`
  home_institution_id = ${scope.institutionId}
  or id in (select staff_member_id from staff_institutions where institution_id = ${scope.institutionId})
`;

/** A Society-level row of one of those staff members. */
const ofStaffAt = (scope: ExportScope): RawBuilder<SqlBool> => sql<boolean>`
  staff_member_id in (select id from staff_members where ${staffAt(scope)})
`;

/**
 * The accounts of the Institution's staff and its students' guardians. An Institution Admin's role always names their
 * staff record (ck_role_assignments_scope), so the staff cover the people the Institution gave a role.
 */
const accountsAt = (scope: ExportScope): RawBuilder<SqlBool> => sql<boolean>`
  id in (select user_id from staff_members where ${staffAt(scope)})
  or id in (
    select user_id from student_guardians
     where student_id in (select id from students where institution_id = ${scope.institutionId})
  )
`;

/**
 * People's tables in Super Admin's full Institution export (PLT-38, plan decision 2): the students and everything
 * about them, and the staff who work at the Institution, whose rows are kept for the whole Society. The sealed Aadhaar
 * bytes never go out; an ordinary export shows the last four digits, as every screen does, and a legal export adds
 * the full number (SDD 13.4).
 */
@Injectable()
export class PeopleExportTables implements OnModuleInit {
  constructor(
    private readonly registry: ExportRegistry,
    private readonly numbers: IdentityNumbers,
  ) {}

  onModuleInit(): void {
    this.registry.add(
      'people',
      [
        // `search_text` is made from the name and numbers for the list's search.
        { table: 'students', purge: 'delete', omit: ['search_text'] },
        {
          table: 'student_identities',
          purge: 'delete',
          omit: ['aadhaar_key_version'],
          reveal: this.aadhaar('student_identities', 'student_id'),
        },
        { table: 'student_guardians', purge: 'delete' },
        { table: 'student_enrolments', purge: 'delete' },
        { table: 'student_section_placements', purge: 'delete' },
        { table: 'student_achievements', purge: 'delete' },
        { table: 'documents', purge: 'delete' },
        { table: 'staff_members', purge: 'delete', rows: staffAt },
        { table: 'staff_institutions', purge: 'delete' },
        {
          table: 'staff_identities',
          purge: 'delete',
          rows: ofStaffAt,
          omit: ['aadhaar_key_version'],
          reveal: this.aadhaar('staff_identities', 'staff_member_id'),
        },
        { table: 'staff_educations', purge: 'delete', rows: ofStaffAt },
        { table: 'staff_emergency_contacts', purge: 'delete', rows: ofStaffAt },
        { table: 'staff_subjects', purge: 'delete', rows: ofStaffAt },
        {
          // The accounts of those people, so a staff member's or a guardian's login email can be read; the sign-in
          // counters and a block's reason are the platform's.
          table: 'users',
          purge: 'tombstone',
          rows: accountsAt,
          omit: [
            'failed_login_count',
            'locked_until',
            'first_login_at',
            'last_login_at',
            'blocked_at',
            'blocked_by',
            'block_reason',
          ],
        },
        { table: 'class_teacher_assignments', purge: 'delete' },
        { table: 'teaching_assignments', purge: 'delete' },
      ],
      {
        import_runs: {
          purge: 'delete',
          reason:
            'The record of each CSV import; the people it added are in students.csv and staff_members.csv',
        },
      },
    );
  }

  /** The full Aadhaar number of a legal export, as `aadhaar_number`; empty where none is recorded. */
  private aadhaar(table: IdentityTable, idColumn: string): ExportReveal {
    return {
      reads: [idColumn, 'aadhaar_ciphertext', 'aadhaar_key_version'],
      writes: ['aadhaar_number'],
      value: (row) => {
        const ciphertext = row['aadhaar_ciphertext'];
        if (!(ciphertext instanceof Buffer)) return { aadhaar_number: null };
        return {
          aadhaar_number: this.numbers.openForLegalExport(
            { ciphertext, keyVersion: Number(row['aadhaar_key_version']) },
            { table, rowId: String(row[idColumn]) },
          ),
        };
      },
    };
  }
}
