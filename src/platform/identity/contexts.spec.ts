import { accessBlockedIn, findContext, mobileContexts, onlyContext } from './contexts.js';
import type { Grant, GuardedChild } from './session.repository.js';

const grant = (
  roleCode: number,
  societyId: string | null,
  institutionId: string | null = null,
): Grant => ({
  roleCode,
  societyId,
  societyName: societyId === null ? null : `Name of ${societyId}`,
  institutionId,
  ownersBlocked: false,
  staffBlocked: false,
  accessBlocked: false,
});

const guarded = (studentId: string, fields: Partial<GuardedChild> = {}): GuardedChild => ({
  studentId,
  societyId: 'soc-1',
  institutionId: 'ins-1',
  institutionName: 'Green Valley School',
  firstName: 'Diya',
  lastName: 'Shetty',
  photoFileId: null,
  className: '7th',
  sectionName: 'A',
  childBlocked: false,
  studentsBlocked: false,
  feesOnly: false,
  ...fields,
});

const parentGrant = (children: GuardedChild[]): Grant => ({
  ...grant(5, null),
  children,
});

const choice = (roleCode: number, societyId: string | null) => ({
  roleCode,
  societyId,
  societyName: societyId === null ? null : `Name of ${societyId}`,
  isBlocked: false,
});

describe('mobileContexts', () => {
  it('drops the Super Admin grant, which acts on the console only', () => {
    expect(mobileContexts([grant(1, null), grant(2, 'soc-1')])).toEqual([choice(2, 'soc-1')]);
  });

  it('makes one context for an Institution Admin of several Institutions in one Society', () => {
    expect(
      mobileContexts([
        grant(3, 'soc-1', 'ins-1'),
        grant(3, 'soc-1', 'ins-2'),
        grant(3, 'soc-2', 'ins-3'),
      ]),
    ).toEqual([choice(3, 'soc-1'), choice(3, 'soc-2')]);
  });

  it('lists a teacher context for a staff record, blocked when the home Institution has its staff blocked', () => {
    const open = { ...grant(4, 'soc-1', 'ins-1') };
    const blocked = { ...grant(4, 'soc-2', 'ins-2'), staffBlocked: true };
    expect(mobileContexts([open, blocked])).toEqual([
      choice(4, 'soc-1'),
      { ...choice(4, 'soc-2'), isBlocked: true },
    ]);
  });

  it('names the staff record and its home Institution on a teacher context, and on no other', () => {
    const teacher = { ...grant(4, 'soc-1', 'ins-1'), staffMemberId: 'stf-1' };
    const admin = { ...grant(3, 'soc-1', 'ins-1'), staffMemberId: 'stf-1' };
    expect(mobileContexts([teacher])).toEqual([
      { ...choice(4, 'soc-1'), staffMemberId: 'stf-1', homeInstitutionId: 'ins-1' },
    ]);
    expect(mobileContexts([admin])).toEqual([choice(3, 'soc-1')]);
  });

  it('names the Society of each context, so two Owner seats can be told apart', () => {
    expect(
      mobileContexts([grant(2, 'soc-1'), grant(2, 'soc-2')]).map((c) => c.societyName),
    ).toEqual(['Name of soc-1', 'Name of soc-2']);
  });

  it("flags an Owner context while the Society's Owners are blocked", () => {
    const blocked = { ...grant(2, 'soc-1'), ownersBlocked: true };
    expect(mobileContexts([blocked, grant(2, 'soc-2')]).map((c) => c.isBlocked)).toEqual([
      true,
      false,
    ]);
  });

  it('flags an Institution Admin context only when every Institution it reaches has its staff blocked', () => {
    const open = grant(3, 'soc-1', 'ins-1');
    const shut = { ...grant(3, 'soc-1', 'ins-2'), staffBlocked: true };
    expect(mobileContexts([shut])[0]?.isBlocked).toBe(true);
    expect(mobileContexts([open, shut])[0]?.isBlocked).toBe(false);
    expect(mobileContexts([shut, { ...shut, institutionId: 'ins-3' }])[0]?.isBlocked).toBe(true);
  });

  it('does not let a staff block flag an Owner context, or an owners block an Admin context', () => {
    const owner = { ...grant(2, 'soc-1'), staffBlocked: true };
    const admin = { ...grant(3, 'soc-1', 'ins-1'), ownersBlocked: true };
    expect(mobileContexts([owner, admin]).map((c) => c.isBlocked)).toEqual([false, false]);
  });

  it('flags the Institution Admin and Teacher / Staff contexts of a Society whose staff record is blocked, and no other', () => {
    const teacher = { ...grant(4, 'soc-1', 'ins-1'), accessBlocked: true };
    const admin = { ...grant(3, 'soc-1', 'ins-1'), accessBlocked: true };
    const elsewhere = grant(4, 'soc-2', 'ins-2');
    const owner = { ...grant(2, 'soc-1'), accessBlocked: true };
    expect(mobileContexts([teacher, admin, elsewhere, owner]).map((c) => c.isBlocked)).toEqual([
      true,
      true,
      false,
      false,
    ]);
  });

  it('lists a child who has left and still owes as fees only, and a parent with no other child still has the context', () => {
    const left = guarded('stu-3', { feesOnly: true, className: null, sectionName: null });
    const [context] = mobileContexts([parentGrant([left])]);
    expect(context).toMatchObject({
      roleCode: 5,
      isBlocked: false,
      children: [{ studentId: 'stu-3', feesOnly: true, className: null }],
    });
  });

  it('makes one Parent context for the person, with no Society and every child, across Societies', () => {
    const two = [
      guarded('stu-1'),
      guarded('stu-2', { societyId: 'soc-2', institutionId: 'ins-2' }),
    ];
    expect(mobileContexts([grant(2, 'soc-1'), parentGrant(two)])).toEqual([
      choice(2, 'soc-1'),
      {
        roleCode: 5,
        societyId: null,
        societyName: null,
        isBlocked: false,
        children: [
          {
            studentId: 'stu-1',
            firstName: 'Diya',
            lastName: 'Shetty',
            photoFileId: null,
            institutionId: 'ins-1',
            institutionName: 'Green Valley School',
            societyId: 'soc-1',
            className: '7th',
            sectionName: 'A',
            isBlocked: false,
            feesOnly: false,
          },
          expect.objectContaining({ studentId: 'stu-2', societyId: 'soc-2', isBlocked: false }),
        ],
      },
    ]);
  });

  it('flags a child blocked by the profile or by the Institution, and the context only when every child is', () => {
    const profile = guarded('stu-1', { childBlocked: true });
    const institution = guarded('stu-2', { studentsBlocked: true });
    const open = guarded('stu-3');
    const [some] = mobileContexts([parentGrant([profile, institution, open])]);
    expect(some?.children?.map((child) => child.isBlocked)).toEqual([true, true, false]);
    expect(some?.isBlocked).toBe(false);
    expect(mobileContexts([parentGrant([profile, institution])])[0]?.isBlocked).toBe(true);
  });

  it('keeps a Society Owner and an Institution Admin of the same Society apart', () => {
    expect(mobileContexts([grant(2, 'soc-1'), grant(3, 'soc-1', 'ins-1')])).toHaveLength(2);
  });
});

describe('onlyContext and findContext', () => {
  const contexts = [choice(2, 'soc-1')];

  it('starts a session only when there is exactly one context', () => {
    expect(onlyContext(contexts)).toEqual(contexts[0]);
    expect(onlyContext([])).toBeNull();
    expect(onlyContext([...contexts, choice(3, 'soc-2')])).toBeNull();
  });

  it('matches the role and the Society exactly', () => {
    expect(findContext(contexts, 2, 'soc-1')).toBe(contexts[0]);
    expect(findContext(contexts, 2, 'soc-2')).toBeUndefined();
    expect(findContext(contexts, 3, 'soc-1')).toBeUndefined();
    expect(findContext(contexts, 5, null)).toBeUndefined();
  });
});

describe('accessBlockedIn', () => {
  it('is true for the role and Society whose staff record is blocked, and false for any other', () => {
    const grants = [
      { ...grant(4, 'soc-1', 'ins-1'), accessBlocked: true },
      grant(4, 'soc-2', 'ins-2'),
      grant(3, 'soc-3', 'ins-3'),
    ];
    expect(accessBlockedIn(grants, 4, 'soc-1')).toBe(true);
    expect(accessBlockedIn(grants, 4, 'soc-2')).toBe(false);
    expect(accessBlockedIn(grants, 3, 'soc-1')).toBe(false);
    expect(accessBlockedIn(grants, 3, 'soc-3')).toBe(false);
  });
});
