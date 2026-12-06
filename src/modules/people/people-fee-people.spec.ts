import type { Tx } from '../../platform/database/index.js';
import type { Principal } from '../../common/auth/access-token-verifier.js';
import type { ChildAccess } from './child-access.js';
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
      {} as ChildAccess,
    );
    expect(await people.describe(tx, 'enrolment-1')).toBe(who);
    expect(describeEnrolment).toHaveBeenCalledWith(tx, 'enrolment-1');
  });
});

function build(enrolment: string | undefined, student: string | undefined) {
  const studentOfEnrolment = vi
    .fn<StudentRepository['studentOfEnrolment']>()
    .mockResolvedValue(student);
  const ofRecord = vi.fn<ChildAccess['ofRecord']>().mockImplementation(async (_principal, find) => {
    expect(await find(tx)).toBe(student);
    return { tenant: { childIds: [student] } } as never;
  });
  const people = new PeopleFeePeople(
    { studentOfEnrolment } as unknown as StudentRepository,
    {} as StudentReadAccess,
    { ofRecord } as unknown as ChildAccess,
  );
  return {
    people,
    studentOfEnrolment,
    ofRecord,
    find: vi.fn<(tx: Tx) => Promise<string | undefined>>().mockResolvedValue(enrolment),
  };
}

describe('PeopleFeePeople.parentContextOfEnrolment', () => {
  const principal = { personId: 'parent-1' } as Principal;

  it('finds the child of the record through the enrolment it belongs to', async () => {
    const t = build('enrolment-1', 'student-1');
    const context = await t.people.parentContextOfEnrolment(principal, t.find);
    expect(context.tenant).toEqual({ childIds: ['student-1'] });
    expect(t.find).toHaveBeenCalledWith(tx);
    expect(t.studentOfEnrolment).toHaveBeenCalledWith(tx, 'enrolment-1');
    expect(t.ofRecord.mock.calls[0]![0]).toBe(principal);
  });

  it('finds no child when the record belongs to no enrolment the parent can see', async () => {
    const t = build(undefined, undefined);
    await t.people.parentContextOfEnrolment(principal, t.find);
    expect(t.studentOfEnrolment).not.toHaveBeenCalled();
  });
});
