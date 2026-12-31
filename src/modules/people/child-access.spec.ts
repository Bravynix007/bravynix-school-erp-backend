import type { Principal } from '../../common/auth/access-token-verifier.js';
import type { RoleCode } from '../../common/auth/roles.js';
import type { DatabaseService, Tx } from '../../platform/database/index.js';
import type { GrantDirectory, GuardedChild } from '../../platform/identity/index.js';
import { ChildAccess } from './child-access.js';

const child = (studentId: string, fields: Partial<GuardedChild> = {}): GuardedChild => ({
  studentId,
  societyId: 'soc-1',
  institutionId: 'ins-1',
  institutionName: 'Green Valley School',
  firstName: 'Diya',
  lastName: null,
  photoFileId: null,
  className: null,
  sectionName: null,
  childBlocked: false,
  studentsBlocked: false,
  feesOnly: false,
  ...fields,
});

const principal = (roleCode: RoleCode | null = 5): Principal => ({
  personId: 'person-1',
  sessionId: 'session-1',
  roleCode,
  societyId: null,
  clientType: 'mobile',
  viaSupportAccess: false,
  displayName: null,
});

const access = (children: GuardedChild[]) => {
  const guardedChildren = vi.fn<GrantDirectory['guardedChildren']>().mockResolvedValue(children);
  const transaction = vi.fn<DatabaseService['transaction']>((_tenant, work) => work({} as Tx));
  return {
    access: new ChildAccess(
      { guardedChildren } as unknown as GrantDirectory,
      { transaction } as unknown as DatabaseService,
    ),
    guardedChildren,
    transaction,
  };
};

const left = () => access([child('stu-1'), child('stu-2', { feesOnly: true })]);

describe('ChildAccess', () => {
  it('names the one child in the tenant, with no Institution, and the child’s own Institution and Society', async () => {
    const { access: childAccess } = access([child('stu-1'), child('stu-2')]);
    await expect(childAccess.of(principal(), 'stu-2')).resolves.toEqual({
      institutionId: 'ins-1',
      societyId: 'soc-1',
      tenant: { personId: 'person-1', roleCode: 5, childIds: ['stu-2'] },
    });
  });

  it('gives the names of a child the caller guards, with the refusals of `of`', async () => {
    const { access: childAccess } = access([
      child('stu-1', { firstName: 'Aarav', lastName: 'Sharma', className: '7th' }),
      child('stu-2', { studentsBlocked: true }),
      child('stu-3', { childBlocked: true }),
    ]);
    await expect(childAccess.namesOf(principal(), 'stu-1')).resolves.toEqual({
      firstName: 'Aarav',
      lastName: 'Sharma',
      className: '7th',
    });
    await expect(childAccess.namesOf(principal(), 'stu-9')).rejects.toMatchObject({ status: 404 });
    await expect(childAccess.namesOf(principal(), 'stu-2')).rejects.toMatchObject({ status: 423 });
    await expect(childAccess.namesOf(principal(), 'stu-3')).rejects.toMatchObject({ status: 403 });
  });

  it('is 404 for a child the caller does not guard', async () => {
    const { access: childAccess } = access([child('stu-1')]);
    await expect(childAccess.of(principal(), 'stu-9')).rejects.toMatchObject({ status: 404 });
  });

  it('is 423 SECTION_BLOCKED (students) when the child’s Institution has its students blocked', async () => {
    const { access: childAccess } = access([child('stu-1', { studentsBlocked: true })]);
    await expect(childAccess.of(principal(), 'stu-1')).rejects.toMatchObject({
      status: 423,
      code: 'SECTION_BLOCKED',
      options: { details: { section: 'students' } },
    });
  });

  it('is 403 CHILD_ACCESS_BLOCKED for a child blocked from the profile, and only that child', async () => {
    const { access: childAccess } = access([
      child('stu-1', { childBlocked: true }),
      child('stu-2'),
    ]);
    await expect(childAccess.of(principal(), 'stu-1')).rejects.toMatchObject({
      status: 403,
      code: 'CHILD_ACCESS_BLOCKED',
    });
    await expect(childAccess.of(principal(), 'stu-2')).resolves.toMatchObject({
      tenant: { childIds: ['stu-2'] },
    });
  });

  it('puts the Institution block before the child block, as the wider one', async () => {
    const { access: childAccess } = access([
      child('stu-1', { childBlocked: true, studentsBlocked: true }),
    ]);
    await expect(childAccess.of(principal(), 'stu-1')).rejects.toMatchObject({ status: 423 });
  });

  it('refuses a caller who is not acting as a parent, without reading any child', async () => {
    const { access: childAccess, guardedChildren } = access([child('stu-1')]);
    await expect(childAccess.of(principal(2), 'stu-1')).rejects.toMatchObject({ status: 403 });
    expect(guardedChildren).not.toHaveBeenCalled();
  });

  it('reads the children once for a request, and again for the next', async () => {
    const { access: childAccess, guardedChildren } = access([child('stu-1'), child('stu-2')]);
    const request = principal();
    await childAccess.of(request, 'stu-1');
    await childAccess.of(request, 'stu-2');
    expect(guardedChildren).toHaveBeenCalledTimes(1);
    await childAccess.of(principal(), 'stu-1');
    expect(guardedChildren).toHaveBeenCalledTimes(2);
  });

  describe('ofRecord', () => {
    it('looks the record up with every child of the caller in the tenant, then checks the child it names', async () => {
      const { access: childAccess, transaction } = access([child('stu-1'), child('stu-2')]);
      const find = vi.fn<(tx: Tx) => Promise<string | undefined>>().mockResolvedValue('stu-2');
      await expect(childAccess.ofRecord(principal(), find)).resolves.toMatchObject({
        tenant: { childIds: ['stu-2'] },
      });
      expect(transaction).toHaveBeenCalledWith(
        { personId: 'person-1', roleCode: 5, childIds: ['stu-1', 'stu-2'] },
        find,
      );
    });

    it('is 404 when the record is not one of their children’s', async () => {
      const { access: childAccess } = access([child('stu-1')]);
      await expect(
        childAccess.ofRecord(principal(), () => Promise.resolve(undefined)),
      ).rejects.toMatchObject({ status: 404 });
    });

    it('is 403 CHILD_ACCESS_BLOCKED for the record of a blocked child', async () => {
      const { access: childAccess } = access([child('stu-1', { childBlocked: true })]);
      await expect(
        childAccess.ofRecord(principal(), () => Promise.resolve('stu-1')),
      ).rejects.toMatchObject({ status: 403, code: 'CHILD_ACCESS_BLOCKED' });
    });

    it('refuses a caller who is not acting as a parent without looking anything up', async () => {
      const { access: childAccess, transaction } = access([child('stu-1')]);
      await expect(
        childAccess.ofRecord(principal(2), () => Promise.resolve('stu-1')),
      ).rejects.toMatchObject({ status: 403 });
      expect(transaction).not.toHaveBeenCalled();
    });
  });

  describe('a child who has left and still owes fees', () => {
    it('is opened for the Fees tab, and for nothing else (404)', async () => {
      const { access: childAccess } = left();
      await expect(childAccess.ofFees(principal(), 'stu-2')).resolves.toMatchObject({
        tenant: { childIds: ['stu-2'] },
      });
      await expect(childAccess.of(principal(), 'stu-2')).rejects.toMatchObject({ status: 404 });
      await expect(childAccess.ofFees(principal(), 'stu-1')).resolves.toMatchObject({
        tenant: { childIds: ['stu-1'] },
      });
    });

    it('is looked for among the records only by a fees record, and an ordinary record never sees the child', async () => {
      const { access: childAccess, transaction } = left();
      const find = vi.fn<(tx: Tx) => Promise<string | undefined>>().mockResolvedValue('stu-2');
      await expect(childAccess.ofFeesRecord(principal(), find)).resolves.toMatchObject({
        tenant: { childIds: ['stu-2'] },
      });
      expect(transaction).toHaveBeenCalledWith(
        { personId: 'person-1', roleCode: 5, childIds: ['stu-1', 'stu-2'] },
        find,
      );
      const ordinary = left();
      await expect(ordinary.access.ofRecord(principal(), find)).rejects.toMatchObject({
        status: 404,
      });
      expect(ordinary.transaction).toHaveBeenCalledWith(
        { personId: 'person-1', roleCode: 5, childIds: ['stu-1'] },
        find,
      );
    });

    it('still answers a block on the child, and refuses a caller who is not a parent', async () => {
      const blocked = access([child('stu-2', { feesOnly: true, childBlocked: true })]);
      await expect(blocked.access.ofFees(principal(), 'stu-2')).rejects.toMatchObject({
        status: 403,
        code: 'CHILD_ACCESS_BLOCKED',
      });
      await expect(left().access.ofFees(principal(2), 'stu-2')).rejects.toMatchObject({
        status: 403,
      });
      await expect(
        left().access.ofFeesRecord(principal(2), () => Promise.resolve('stu-2')),
      ).rejects.toMatchObject({ status: 403 });
    });
  });
});
