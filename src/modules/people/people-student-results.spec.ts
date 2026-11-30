import type { Principal } from '../../common/auth/access-token-verifier.js';
import type { Tx } from '../../platform/database/index.js';
import type { InstitutionContext } from '../../platform/tenancy/index.js';
import { PeopleStudentResults } from './people-student-results.js';
import type { StudentReadAccess } from './student-read-access.js';
import type { StudentRepository } from './student.repository.js';

describe('PeopleStudentResults', () => {
  it('gives Exams People’s read access to the student, and the student’s enrolment in a year', async () => {
    const context = { institutionId: 'inst-1' } as InstitutionContext;
    const contextOf = vi.fn<StudentReadAccess['contextOf']>().mockResolvedValue(context);
    const enrolmentIn = vi.fn<StudentRepository['enrolmentIn']>().mockResolvedValue('enrolment-1');
    const results = new PeopleStudentResults(
      { contextOf } as unknown as StudentReadAccess,
      { enrolmentIn } as unknown as StudentRepository,
    );
    const principal = { personId: 'person-1' } as Principal;
    const tx = {} as Tx;
    expect(await results.contextOf(principal, 'student-1')).toBe(context);
    expect(contextOf).toHaveBeenCalledWith(principal, 'student-1');
    expect(await results.enrolmentIn(tx, 'student-1', 'year-1')).toBe('enrolment-1');
    expect(enrolmentIn).toHaveBeenCalledWith(tx, 'student-1', 'year-1');
  });
});
