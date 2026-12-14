import type { Principal } from '../../common/auth/access-token-verifier.js';
import { ApiResult } from '../../common/http/api-result.js';
import { FixedClock } from '../../common/time/clock.js';
import type { AuditService } from '../../platform/audit/index.js';
import type { DatabaseService, Tx } from '../../platform/database/index.js';
import type { IdempotencyService } from '../../platform/idempotency/index.js';
import type { PersonDirectory } from '../../platform/identity/index.js';
import type { Notifications } from '../../platform/notifications/index.js';
import type { RequestScope, ScopeService } from '../../platform/tenancy/index.js';
import type { SectionDirectory, StaffDirectory, TeachingStaff } from '../academic-setup/index.js';
import type { AnnouncementPeople } from './announcement-people.js';
import type { SendAnnouncementDto } from './announcement.dto.js';
import type { AnnouncementRepository } from './announcement.repository.js';
import { AnnouncementService, targetErrors } from './announcement.service.js';

const id = (n: number) => `0198f0a0-0000-7000-8000-${n.toString().padStart(12, '0')}`;
const SOCIETY = id(1);
const FIRST = id(2);
const SECOND = id(3);
const SECTION = id(4);
const STUDENT = id(5);
const STAFF = id(6);
const OTHER_SECTION = id(7);

const principal = (roleCode: Principal['roleCode']): Principal => ({
  personId: id(100),
  sessionId: id(101),
  roleCode,
  societyId: SOCIETY,
  clientType: 'mobile',
  viaSupportAccess: false,
  displayName: null,
});

const scope = (institutionIds: string[]): RequestScope =>
  ({
    personId: id(100),
    roleCode: 2,
    societyId: SOCIETY,
    institutions: institutionIds.map((institutionId) => ({
      id: institutionId,
      staffBlocked: false,
    })),
    tenant: { societyId: SOCIETY, institutionIds },
  }) as RequestScope;

const body = (fields: Partial<SendAnnouncementDto> = {}): SendAnnouncementDto =>
  ({ audienceType: 1, title: 'Holiday', body: 'Shut on Monday', ...fields }) as SendAnnouncementDto;

const setup = (institutionIds = [FIRST, SECOND]) => {
  const insert = vi.fn<AnnouncementRepository['insert']>().mockResolvedValue();
  const forPrincipal = vi
    .fn<ScopeService['forPrincipal']>()
    .mockResolvedValue(scope(institutionIds));
  const contextOf = vi.fn<SectionDirectory['contextOf']>().mockResolvedValue({
    institutionId: FIRST,
    societyId: SOCIETY,
    tenant: { societyId: SOCIETY, institutionIds: [FIRST] },
  });
  const ownSectionIds = vi
    .fn<TeachingStaff['ownSectionIds']>()
    .mockResolvedValue(new Set([SECTION]));
  const ownRecord = vi
    .fn<StaffDirectory['ownRecord']>()
    .mockResolvedValue({ staffMemberId: STAFF, homeInstitutionId: FIRST });
  const people = {
    teacherUserIds: vi
      .fn<AnnouncementPeople['teacherUserIds']>()
      .mockResolvedValue([id(10), id(11)]),
    adminUserIds: vi.fn<AnnouncementPeople['adminUserIds']>().mockResolvedValue([id(12), id(100)]),
    parentUserIds: vi.fn<AnnouncementPeople['parentUserIds']>().mockResolvedValue([id(13)]),
    sectionReceivers: vi
      .fn<AnnouncementPeople['sectionReceivers']>()
      .mockResolvedValue([{ userId: id(13), studentId: STUDENT }]),
    student: vi.fn<AnnouncementPeople['student']>().mockResolvedValue({
      institutionId: FIRST,
      sectionId: SECTION,
      receivers: [{ userId: id(13), studentId: STUDENT }],
    }),
    staffMember: vi
      .fn<AnnouncementPeople['staffMember']>()
      .mockResolvedValue({ institutionId: FIRST, userId: id(11) }),
  };
  const notify = vi.fn<Notifications['notify']>().mockResolvedValue(id(900));
  const record = vi.fn<AuditService['record']>().mockResolvedValue(id(901));
  const run = vi.fn<IdempotencyService['run']>((_call, work) =>
    work({} as Tx).then((outcome) => outcome.result),
  );
  const describe = vi
    .fn<PersonDirectory['describe']>()
    .mockResolvedValue(
      new Map([[id(100), { id: id(100), displayName: 'Asha Rao', roleName: 'Owner' }]]),
    );
  const transaction = vi.fn<DatabaseService['transaction']>((_tenant, work) => work({} as Tx));
  const service = new AnnouncementService(
    { transaction } as unknown as DatabaseService,
    { insert } as unknown as AnnouncementRepository,
    { forPrincipal } as unknown as ScopeService,
    { contextOf } as unknown as SectionDirectory,
    { ownSectionIds } as unknown as TeachingStaff,
    { ownRecord } as unknown as StaffDirectory,
    people as unknown as AnnouncementPeople,
    { describe } as unknown as PersonDirectory,
    { run } as unknown as IdempotencyService,
    { notify } as unknown as Notifications,
    { record } as unknown as AuditService,
    new FixedClock('2026-12-07T10:00:00.000Z'),
  );
  return { service, insert, notify, record, people, ownSectionIds, contextOf, run, forPrincipal };
};

const sendAs = (
  t: ReturnType<typeof setup>,
  who: Principal['roleCode'],
  fields: Partial<SendAnnouncementDto> = {},
) => t.service.send(principal(who), 'key', body(fields));

describe('targetErrors', () => {
  it('wants the target the type needs, and none of the others', () => {
    expect(targetErrors(1, body())).toEqual([]);
    expect(targetErrors(5, body({ targetStudentId: STUDENT }))).toEqual([]);
    expect(targetErrors(5, body())).toEqual([
      expect.objectContaining({ field: 'targetStudentId', code: 'REQUIRED' }),
    ]);
    expect(targetErrors(1, body({ targetSectionId: SECTION }))).toEqual([
      expect.objectContaining({ field: 'targetSectionId', code: 'FIELD_NOT_ALLOWED' }),
    ]);
  });
});

describe('AnnouncementService.send', () => {
  it('tells the admins, teachers and parents of the Institution once, never the sender, and says how many', async () => {
    const t = setup();
    const result = await sendAs(t, 2, { institutionId: FIRST });
    expect(result).toBeInstanceOf(ApiResult);
    expect(result.data).toEqual({ id: expect.any(String), recipientCount: 4 });
    expect(t.notify).toHaveBeenCalledTimes(1);
    const [, notice, actor] = t.notify.mock.calls[0]!;
    expect(actor).toBe(id(100));
    expect(notice).toMatchObject({
      institutionId: FIRST,
      category: 8,
      tab: 2,
      senderDisplayName: 'Asha Rao',
      target: { type: 12 },
    });
    expect(notice.receivers.map((r) => r.userId).toSorted()).toEqual(
      [id(10), id(11), id(12), id(13)].toSorted(),
    );
    expect(t.insert).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        institution_id: FIRST,
        sender_role_code: 2,
        sender_display_name: 'Asha Rao',
        recipient_count: 4,
      }),
    );
    expect(t.record).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ action: 'announcement.send', institutionId: FIRST }),
    );
  });

  it('writes one notice for each Institution when an Owner names none, and records none', async () => {
    const t = setup();
    await sendAs(t, 2, { institutionId: null });
    expect(t.notify.mock.calls.map(([, notice]) => notice.institutionId)).toEqual([FIRST, SECOND]);
    expect(t.insert).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ institution_id: null }),
    );
  });

  it('sends the teachers alone, or the parents alone, to the tab of their group', async () => {
    const t = setup();
    await sendAs(t, 3, { audienceType: 2, institutionId: FIRST });
    expect(t.people.parentUserIds).not.toHaveBeenCalled();
    expect(t.people.adminUserIds).not.toHaveBeenCalled();
    expect(t.notify.mock.calls[0]?.[1]).toMatchObject({ tab: 3 });
    await sendAs(t, 3, { audienceType: 3, institutionId: FIRST });
    expect(t.notify.mock.calls[1]?.[1]).toMatchObject({ tab: 4 });
  });

  it('refuses an audience the role may not send to before it opens anything', async () => {
    const t = setup();
    await expect(sendAs(t, 4, { audienceType: 2 })).rejects.toMatchObject({
      status: 403,
      code: 'AUDIENCE_NOT_ALLOWED',
    });
    await expect(sendAs(t, 5)).rejects.toMatchObject({ status: 403 });
    expect(t.run).not.toHaveBeenCalled();
    expect(t.forPrincipal).not.toHaveBeenCalled();
  });

  it('refuses a missing or surplus target with 400 before it opens anything', async () => {
    const t = setup();
    await expect(sendAs(t, 2, { audienceType: 5 })).rejects.toMatchObject({ status: 400 });
    expect(t.run).not.toHaveBeenCalled();
  });

  it('asks an Admin which Institution, and refuses one they do not reach with 404', async () => {
    const t = setup([FIRST]);
    await expect(sendAs(t, 3)).rejects.toMatchObject({
      status: 400,
      options: { errors: [{ field: 'institutionId', code: 'REQUIRED' }] },
    });
    await expect(sendAs(t, 3, { institutionId: SECOND })).rejects.toMatchObject({ status: 404 });
  });

  it('lets a teacher tell everyone of their home Institution and no other', async () => {
    const t = setup([FIRST]);
    await sendAs(t, 4);
    expect(t.notify.mock.calls[0]?.[1].institutionId).toBe(FIRST);
    await expect(sendAs(t, 4, { institutionId: SECOND })).rejects.toMatchObject({
      status: 403,
      code: 'AUDIENCE_NOT_ALLOWED',
    });
  });

  it('lets a teacher tell a section they lead or teach, and refuses one they do not', async () => {
    const t = setup([FIRST]);
    await sendAs(t, 4, { audienceType: 4, targetSectionId: SECTION });
    expect(t.notify.mock.calls[0]?.[1]).toMatchObject({ tab: 1, institutionId: FIRST });
    await expect(
      sendAs(t, 4, { audienceType: 4, targetSectionId: OTHER_SECTION }),
    ).rejects.toMatchObject({ status: 403, code: 'AUDIENCE_NOT_ALLOWED' });
  });

  it('refuses a section whose Institution the caller does not reach, and one that names another Institution', async () => {
    const t = setup([SECOND]);
    await expect(sendAs(t, 3, { audienceType: 1, institutionId: FIRST })).rejects.toMatchObject({
      status: 404,
    });
    const u = setup([FIRST]);
    await expect(
      u.service.send(
        principal(4),
        'key',
        body({ audienceType: 4, targetSectionId: SECTION, institutionId: SECOND }),
      ),
    ).rejects.toMatchObject({ status: 400 });
  });

  it('tells a student’s guardians with the child, and a teacher only for a student of their sections', async () => {
    const t = setup([FIRST]);
    await sendAs(t, 4, { audienceType: 5, targetStudentId: STUDENT });
    expect(t.notify.mock.calls[0]?.[1].receivers).toEqual([{ userId: id(13), studentId: STUDENT }]);
    t.people.student.mockResolvedValue({
      institutionId: FIRST,
      sectionId: OTHER_SECTION,
      receivers: [],
    });
    await expect(sendAs(t, 4, { audienceType: 5, targetStudentId: STUDENT })).rejects.toMatchObject(
      {
        status: 403,
      },
    );
    t.people.student.mockResolvedValue({ institutionId: FIRST, sectionId: null, receivers: [] });
    await expect(sendAs(t, 4, { audienceType: 5, targetStudentId: STUDENT })).rejects.toMatchObject(
      {
        status: 403,
      },
    );
    t.people.student.mockResolvedValue(undefined);
    await expect(sendAs(t, 2, { audienceType: 5, targetStudentId: STUDENT })).rejects.toMatchObject(
      {
        status: 404,
      },
    );
  });

  it('tells one staff member, none for one with no login, and only a colleague for a teacher', async () => {
    const t = setup([FIRST]);
    await sendAs(t, 3, { audienceType: 6, targetStaffMemberId: STAFF });
    expect(t.notify.mock.calls[0]?.[1].receivers).toEqual([{ userId: id(11), studentId: null }]);
    t.people.staffMember.mockResolvedValue({ institutionId: FIRST, userId: null });
    const result = await sendAs(t, 3, { audienceType: 6, targetStaffMemberId: STAFF });
    expect(result.data).toMatchObject({ recipientCount: 0 });
    expect(t.notify).toHaveBeenCalledTimes(1);
    t.people.staffMember.mockResolvedValue(undefined);
    await expect(
      sendAs(t, 3, { audienceType: 6, targetStaffMemberId: STAFF }),
    ).rejects.toMatchObject({
      status: 404,
    });
  });
});

describe('AnnouncementService.audiences', () => {
  it('shows an Owner every Institution and an Admin their own', async () => {
    const t = setup();
    expect(await t.service.audiences(principal(2))).toEqual({
      audienceTypes: [1, 2, 3, 5, 6],
      allInstitutions: true,
      institutionIds: [FIRST, SECOND],
      sectionIds: [],
    });
    const u = setup([FIRST]);
    expect(await u.service.audiences(principal(3))).toMatchObject({
      allInstitutions: false,
      institutionIds: [FIRST],
    });
  });

  it('shows a teacher their home Institution and the sections they lead or teach', async () => {
    const t = setup([FIRST]);
    expect(await t.service.audiences(principal(4))).toEqual({
      audienceTypes: [1, 4, 5, 6],
      allInstitutions: false,
      institutionIds: [FIRST],
      sectionIds: [SECTION],
    });
  });

  it('is refused to a parent', async () => {
    const t = setup();
    await expect(t.service.audiences(principal(5))).rejects.toMatchObject({ status: 403 });
  });
});
