import type { Tx } from '../../platform/database/index.js';
import { PeopleFeePeople } from './people-fee-people.js';
import type { StudentReadAccess } from './student-read-access.js';
import type { StudentRepository } from './student.repository.js';

const tx = {} as Tx;

describe('PeopleFeePeople.describe', () => {
  it('tells Fees who an enrolment is, from People’s own repository', async () => {
    const who = {
      firstName: 'Diya',
      lastName: 'Rao',
      admissionNo: 'A-1',
      classId: 'c',
      sectionId: null,
    };
    const describeEnrolment = vi
      .fn<StudentRepository['describeEnrolment']>()
      .mockResolvedValue(who);
    const people = new PeopleFeePeople(
      { describeEnrolment } as unknown as StudentRepository,
      {} as StudentReadAccess,
    );
    expect(await people.describe(tx, 'enrolment-1')).toBe(who);
    expect(describeEnrolment).toHaveBeenCalledWith(tx, 'enrolment-1');
  });
});
