import { sqlRecorder } from '../../../test/support/sql-recorder.js';
import type { DatabaseService } from '../../platform/database/index.js';
import { FeeReminderRepository } from './fee-reminder.repository.js';

const repository = new FeeReminderRepository({} as DatabaseService);

describe('FeeReminderRepository', () => {
  it('reads the unpaid instalments of active accounts in a window of due dates, oldest first', async () => {
    const { tx, queries } = sqlRecorder([
      [
        {
          society_id: 's',
          institution_id: 'i',
          fee_account_id: 'a',
          instalment_no: 2,
          due_date: '2026-06-13',
          student_enrolment_id: 'e',
        },
      ],
    ]);
    expect(await repository.unpaid(tx, '2026-06-03', '2026-06-13')).toEqual([
      {
        societyId: 's',
        institutionId: 'i',
        feeAccountId: 'a',
        instalmentNo: 2,
        dueDate: '2026-06-13',
        studentEnrolmentId: 'e',
      },
    ]);
    const { sql, parameters } = queries[0]!;
    expect(sql).toMatch(/"i"\."amount_paid" < "i"\."amount_due"/);
    expect(sql).toMatch(/"i"\."due_date" >= \$1 and "i"\."due_date" <= \$2/);
    expect(sql).toMatch(/"a"\."account_status" = \$3/);
    expect(sql).toMatch(/order by "i"\."due_date", "i"\."fee_account_id", "i"\."instalment_no"/);
    expect(parameters).toEqual(['2026-06-03', '2026-06-13', 1]);
  });

  it('counts the students with an instalment overdue, each once', async () => {
    const { tx, queries } = sqlRecorder([[{ students: '3' }]]);
    expect(await repository.overdueStudents(tx, '2026-06-08')).toBe(3);
    expect(queries[0]!.sql).toMatch(/count\(distinct "a"\."student_enrolment_id"\)/);
    expect(queries[0]!.sql).toMatch(/"i"\."due_date" < \$1/);
  });
});
