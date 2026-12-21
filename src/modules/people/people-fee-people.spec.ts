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
  const ofFeesRecord = vi
    .fn<ChildAccess['ofFeesRecord']>()
    .mockImplementation(async (_principal, find) => {
      expect(await find(tx)).toBe(student);
      return { tenant: { childIds: [student] } } as never;
    });
  const people = new PeopleFeePeople(
    { studentOfEnrolment } as unknown as StudentRepository,
    {} as StudentReadAccess,
    { ofFeesRecord } as unknown as ChildAccess,
  );
  return {
    people,
    studentOfEnrolment,
    ofFeesRecord,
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
    expect(t.ofFeesRecord.mock.calls[0]![0]).toBe(principal);
  });

  it('finds no child when the record belongs to no enrolment the parent can see', async () => {
    const t = build(undefined, undefined);
    await t.people.parentContextOfEnrolment(principal, t.find);
    expect(t.studentOfEnrolment).not.toHaveBeenCalled();
  });
});

const read = (roleCode: number) => {
  const contextOf = vi
    .fn<StudentReadAccess['contextOf']>()
    .mockResolvedValue({ tenant: { staff: true } } as never);
  const ofFees = vi
    .fn<ChildAccess['ofFees']>()
    .mockResolvedValue({ tenant: { childIds: ['stu-1'] } } as never);
  const people = new PeopleFeePeople(
    {} as StudentRepository,
    { contextOf } as unknown as StudentReadAccess,
    { ofFees } as unknown as ChildAccess,
  );
  return { people, contextOf, ofFees, principal: { personId: 'p-1', roleCode } as Principal };
};

describe('PeopleFeePeople.contextOf', () => {
  it('opens a parent’s read through the fees door of their children, which includes one who has left', async () => {
    const t = read(5);
    const context = await t.people.contextOf(t.principal, 'stu-1');
    expect(context.tenant).toEqual({ childIds: ['stu-1'] });
    expect(t.ofFees).toHaveBeenCalledWith(t.principal, 'stu-1');
    expect(t.contextOf).not.toHaveBeenCalled();
  });

  it('leaves everyone else to the student read access', async () => {
    const t = read(3);
    const context = await t.people.contextOf(t.principal, 'stu-1');
    expect(context.tenant).toEqual({ staff: true });
    expect(t.contextOf).toHaveBeenCalledWith(t.principal, 'stu-1');
    expect(t.ofFees).not.toHaveBeenCalled();
  });
});

describe('PeopleFeePeople.guardiansOf', () => {
  it('groups the guardians of each student, from People’s own repository', async () => {
    const feeGuardians = vi.fn<StudentRepository['feeGuardians']>().mockResolvedValue([
      { enrolmentId: 'e1', studentId: 's1', firstName: 'Diya', userId: 'u1' },
      { enrolmentId: 'e1', studentId: 's1', firstName: 'Diya', userId: 'u2' },
      { enrolmentId: 'e2', studentId: 's2', firstName: 'Ravi', userId: 'u1' },
    ]);
    const people = new PeopleFeePeople(
      { feeGuardians } as unknown as StudentRepository,
      {} as StudentReadAccess,
      {} as ChildAccess,
    );
    expect(await people.guardiansOf(tx, ['e1', 'e2'])).toEqual([
      { studentEnrolmentId: 'e1', studentId: 's1', firstName: 'Diya', userIds: ['u1', 'u2'] },
      { studentEnrolmentId: 'e2', studentId: 's2', firstName: 'Ravi', userIds: ['u1'] },
    ]);
    expect(feeGuardians).toHaveBeenCalledWith(tx, ['e1', 'e2'], false);
  });

  it('asks only for the guardians a notice can reach when told to', async () => {
    const feeGuardians = vi.fn<StudentRepository['feeGuardians']>().mockResolvedValue([]);
    const people = new PeopleFeePeople(
      { feeGuardians } as unknown as StudentRepository,
      {} as StudentReadAccess,
      {} as ChildAccess,
    );
    await people.guardiansOf(tx, ['e1'], true);
    expect(feeGuardians).toHaveBeenCalledWith(tx, ['e1'], true);
  });
});

describe('PeopleFeePeople.page', () => {
  it('lists the students of the enrolments Fees names, and nobody when it names none', async () => {
    const page = vi.fn<StudentRepository['page']>().mockResolvedValue({ rows: [], total: 0 });
    const people = new PeopleFeePeople(
      { page } as unknown as StudentRepository,
      {} as StudentReadAccess,
      {} as ChildAccess,
    );
    await people.page(
      tx,
      { institutionId: 'i', academicYearId: 'y', classId: 'c', inEnrolmentIds: ['e1'] },
      [],
      20,
      0,
    );
    expect(page.mock.calls[0]![1]).toMatchObject({ statuses: [1], inEnrolmentIds: ['e1'] });
  });
});
