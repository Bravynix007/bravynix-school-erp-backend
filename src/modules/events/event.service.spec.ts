import type { Principal } from '../../common/auth/access-token-verifier.js';
import { AppException } from '../../common/http/app-exception.js';
import { FixedClock } from '../../common/time/clock.js';
import type { AuditService } from '../../platform/audit/index.js';
import type { DatabaseService, TenantContext, Tx } from '../../platform/database/index.js';
import type { FileDirectory } from '../../platform/files/index.js';
import type { PersonDirectory } from '../../platform/identity/index.js';
import type { MasterReferences } from '../../platform/masters/index.js';
import type {
  ChildContexts,
  InstitutionContext,
  ScopeService,
} from '../../platform/tenancy/index.js';
import type { Notifications } from '../../platform/notifications/index.js';
import type { AcademicYearDirectory } from '../academic-setup/index.js';
import type { EventPeople } from './event-people.js';
import type { CreateEventDto, UpdateEventDto } from './event.dto.js';
import type { EventRepository, EventRow } from './event.repository.js';
import { EventService } from './event.service.js';
import type { HolidayCalendar } from './holiday-calendar.js';

const principal = (roleCode: number) =>
  ({
    personId: 'person-1',
    sessionId: 'session-1',
    roleCode,
    societyId: 'society-1',
    clientType: 'mobile',
    viaSupportAccess: false,
    displayName: null,
  }) as Principal;
const owner = principal(2);
const admin = principal(3);
const teacher = principal(4);

const tenant: TenantContext = {
  personId: 'person-1',
  roleCode: 2,
  societyId: 'society-1',
  institutionIds: ['inst-1', 'inst-2'],
};
const childTenantValue: TenantContext = {
  personId: 'parent-9',
  roleCode: 5,
  childIds: ['child-1'],
};
const childContext: InstitutionContext = {
  institutionId: 'inst-1',
  societyId: 'society-1',
  tenant: childTenantValue,
};
const parent = principal(5);
const narrowed: TenantContext = { ...tenant, institutionIds: ['inst-2'] };
const context: InstitutionContext = {
  institutionId: 'inst-2',
  societyId: 'society-1',
  tenant: narrowed,
};

const event = (overrides: Partial<EventRow> = {}): EventRow => ({
  id: 'event-1',
  created_at: new Date('2026-11-01T00:00:00.000Z'),
  created_by: 'person-1',
  updated_at: new Date('2026-11-01T00:00:00.000Z'),
  updated_by: 'person-1',
  version: 1,
  status: 1,
  society_id: 'society-1',
  scope: 2,
  institution_id: 'inst-1',
  title: 'Annual Day',
  description: null,
  venue: null,
  start_date: '2026-12-22',
  end_date: '2026-12-24',
  duration_label: '3 Days',
  audience: 1,
  preset_image_code: null,
  image_file_id: null,
  is_holiday: false,
  holiday_type: null,
  holiday_for_students: false,
  holiday_for_staff: false,
  ...overrides,
});

const refusal = async (work: Promise<unknown>) => {
  try {
    await work;
  } catch (error) {
    if (error instanceof AppException) {
      return {
        status: error.status as number,
        code: error.code,
        fields: (error.options.errors ?? []).map((e) => e.field),
      };
    }
    throw error;
  }
  throw new Error('expected a refusal');
};

const created: CreateEventDto = {
  title: 'Annual Day',
  startDate: '2026-12-22',
  endDate: '2026-12-24',
  durationLabel: '3 Days',
  scope: 2,
  institutionId: 'inst-1',
};

function build(current: EventRow | null = event(), currentClasses: string[] = []) {
  const tx = {} as Tx;
  const transaction = vi.fn<DatabaseService['transaction']>((_tenant, work) => work(tx));
  const list = vi.fn<EventRepository['list']>().mockResolvedValue([event()]);
  const find = vi.fn<EventRepository['find']>().mockResolvedValue(current ?? undefined);
  const insert = vi
    .fn<EventRepository['insert']>()
    .mockImplementation((_tx, values) =>
      Promise.resolve(event({ ...(values as Partial<EventRow>), id: 'event-new' })),
    );
  const update = vi
    .fn<EventRepository['update']>()
    .mockImplementation((_tx, id, changes) =>
      Promise.resolve(event({ ...current, ...(changes as Partial<EventRow>), id, version: 2 })),
    );
  const classesOf = vi
    .fn<EventRepository['classesOf']>()
    .mockResolvedValue(current ? new Map([[current.id, currentClasses]]) : new Map());
  const replaceClasses = vi.fn<EventRepository['replaceClasses']>().mockResolvedValue();
  const forPrincipal = vi
    .fn<ScopeService['forPrincipal']>()
    .mockResolvedValue({ tenant, societyId: 'society-1' } as Awaited<
      ReturnType<ScopeService['forPrincipal']>
    >);
  const requireInstitution = vi.fn<ScopeService['requireInstitution']>().mockResolvedValue(context);
  const requireAllShown = vi.fn<MasterReferences['requireAllShown']>().mockResolvedValue();
  const openYear = vi
    .fn<AcademicYearDirectory['openYear']>()
    .mockResolvedValue({ startDate: '2026-06-01', endDate: '2027-03-31' } as Awaited<
      ReturnType<AcademicYearDirectory['openYear']>
    >);
  const record = vi.fn<AuditService['record']>().mockResolvedValue('audit-1');
  const notify = vi.fn<Notifications['notify']>().mockResolvedValue('job-1');
  const staffUserIds = vi
    .fn<EventPeople['staffUserIds']>()
    .mockResolvedValue(['person-1', 'staff-1', 'staff-2']);
  const parentUserIds = vi
    .fn<EventPeople['parentUserIds']>()
    .mockResolvedValue(['parent-1', 'staff-2']);
  const childTenant = vi.fn<ChildContexts['of']>().mockResolvedValue(childContext);
  const childPlaces = vi.fn<EventPeople['childPlaces']>().mockResolvedValue([]);
  const parentsLosingHoliday = vi.fn<EventPeople['parentsLosingHoliday']>().mockResolvedValue([]);
  const forPlaces = vi
    .fn<(tx: Tx, rows: EventRow[]) => Promise<EventRow[]>>()
    .mockImplementation((_tx, rows) => Promise.resolve(rows));
  const requireUploaded = vi.fn<FileDirectory['requireUploaded']>().mockResolvedValue();
  const institutionOf = vi.fn<FileDirectory['institutionOf']>().mockResolvedValue('inst-1');
  const publicUrls = vi
    .fn<FileDirectory['publicUrls']>()
    .mockResolvedValue(new Map([['file-1', 'https://files.test/public/file-1']]));
  const service = new EventService(
    { transaction } as unknown as DatabaseService,
    { list, find, insert, update, classesOf, replaceClasses } as unknown as EventRepository,
    { forPrincipal, requireInstitution } as unknown as ScopeService,
    { requireAllShown } as unknown as MasterReferences,
    { openYear } as unknown as AcademicYearDirectory,
    {
      describe: vi.fn<PersonDirectory['describe']>().mockResolvedValue(new Map()),
    } as unknown as PersonDirectory,
    { record } as unknown as AuditService,
    { notify } as unknown as Notifications,
    { staffUserIds, parentUserIds, childPlaces, parentsLosingHoliday } as unknown as EventPeople,
    { of: childTenant } as unknown as ChildContexts,
    { requireUploaded, publicUrls, institutionOf } as unknown as FileDirectory,
    { forPlaces } as unknown as HolidayCalendar,
    new FixedClock('2026-12-01T04:30:00.000Z'),
  );
  return {
    service,
    transaction,
    list,
    find,
    insert,
    update,
    classesOf,
    replaceClasses,
    forPrincipal,
    requireInstitution,
    requireAllShown,
    openYear,
    record,
    notify,
    staffUserIds,
    parentUserIds,
    childTenant,
    childPlaces,
    parentsLosingHoliday,
    forPlaces,
    requireUploaded,
    publicUrls,
    institutionOf,
  };
}

const edit = (fields: Partial<UpdateEventDto> = {}): UpdateEventDto => ({
  version: 1,
  ...fields,
});

const ofSomeClasses = (id: string, start: string, end: string) =>
  event({
    id,
    start_date: start,
    end_date: end,
    is_holiday: true,
    holiday_type: 1,
    holiday_for_students: true,
  });

/** The days of the event the specs make. */
const days = { from: '2026-12-22', to: '2026-12-24' };

describe('EventService.list', () => {
  it('reads the Society’s tenant for the audiences of the role, and by default holidays and plain events', async () => {
    const { service, list, transaction } = build();
    const result = await service.list(teacher, { from: '2026-12-01', to: '2026-12-31' });
    expect(transaction).toHaveBeenCalledWith(tenant, expect.any(Function));
    expect(list).toHaveBeenCalledWith(expect.anything(), {
      from: '2026-12-01',
      to: '2026-12-31',
      holidaysOnly: false,
      audiences: [1, 3],
      forStudents: false,
    });
    expect(result.data).toHaveLength(1);
  });

  it('narrows to one Institution the caller reaches, and keeps holidays only when asked', async () => {
    const { service, list, requireInstitution, transaction } = build();
    await service.list(admin, {
      from: '2026-12-01',
      to: '2026-12-31',
      institutionId: 'inst-2',
      holidays: true,
    });
    expect(requireInstitution).toHaveBeenCalledWith(admin, 'inst-2');
    expect(transaction).toHaveBeenCalledWith(narrowed, expect.any(Function));
    expect(list).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ holidaysOnly: true }),
    );
  });

  it('is 403 for a caller with no Society', async () => {
    const { service, forPrincipal } = build();
    forPrincipal.mockResolvedValue({ societyId: null } as Awaited<
      ReturnType<ScopeService['forPrincipal']>
    >);
    expect(
      await refusal(service.list(owner, { from: '2026-12-01', to: '2026-12-31' })),
    ).toMatchObject({ status: 403 });
  });

  it('takes the dates of an academic year, which needs its Institution and no dates, and is 404 when it is not open', async () => {
    const { service, list, openYear } = build();
    await service.list(owner, { academicYearId: 'year-1', institutionId: 'inst-2' });
    expect(openYear).toHaveBeenCalledWith(expect.anything(), 'year-1', 'inst-2');
    expect(list).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ from: '2026-06-01', to: '2027-03-31' }),
    );
    expect(await refusal(service.list(owner, { academicYearId: 'year-1' }))).toMatchObject({
      fields: ['institutionId'],
    });
    expect(
      await refusal(
        service.list(owner, {
          academicYearId: 'year-1',
          institutionId: 'inst-2',
          from: '2026-12-01',
        }),
      ),
    ).toMatchObject({ fields: ['from'] });
    openYear.mockResolvedValue(undefined);
    expect(
      await refusal(service.list(owner, { academicYearId: 'year-1', institutionId: 'inst-2' })),
    ).toMatchObject({ status: 404 });
  });

  it('asks for both dates, and a span of at most 366 days', async () => {
    const { service } = build();
    expect(await refusal(service.list(owner, {}))).toMatchObject({ fields: ['from', 'to'] });
    expect(await refusal(service.list(owner, { to: '2026-12-31' }))).toMatchObject({
      fields: ['from'],
    });
    expect(
      await refusal(service.list(owner, { from: '2026-01-01', to: '2027-01-02' })),
    ).toMatchObject({
      status: 400,
      code: 'RANGE_TOO_LARGE',
    });
  });
});

describe('EventService.get', () => {
  it('shows an active event for an audience of the role, and is 404 for another, a deactivated one or none', async () => {
    expect((await build(event({ audience: 3 })).service.get(teacher, 'event-1', {})).id).toBe(
      'event-1',
    );
    expect(
      await refusal(build(event({ audience: 2 })).service.get(teacher, 'event-1', {})),
    ).toMatchObject({ status: 404 });
    expect(
      await refusal(build(event({ status: 0 })).service.get(owner, 'event-1', {})),
    ).toMatchObject({
      status: 404,
    });
    expect(await refusal(build(null).service.get(owner, 'event-1', {}))).toMatchObject({
      status: 404,
    });
  });
});

describe('EventService.create', () => {
  it('writes the event with its author, the classes of a holiday and one audit entry', async () => {
    const { service, insert, replaceClasses, requireAllShown, record, transaction } = build();
    const result = await service.create(owner, {
      ...created,
      isHoliday: true,
      holidayType: 3,
      holidayForStudents: true,
      holidayPredefinedClassIds: ['c2', 'c1'],
    });
    expect(transaction).toHaveBeenCalledWith(narrowed, expect.any(Function));
    expect(insert).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        society_id: 'society-1',
        scope: 2,
        institution_id: 'inst-1',
        audience: 1,
        is_holiday: true,
        holiday_type: 3,
        created_by: 'person-1',
        updated_by: 'person-1',
      }),
    );
    expect(requireAllShown).toHaveBeenCalledWith(expect.anything(), 'predefined_classes', [
      { id: 'c2', field: 'holidayPredefinedClassIds[0]' },
      { id: 'c1', field: 'holidayPredefinedClassIds[1]' },
    ]);
    expect(replaceClasses).toHaveBeenCalledWith(expect.anything(), 'event-new', 'society-1', [
      'c2',
      'c1',
    ]);
    expect(record).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        action: 'event.created',
        institutionId: 'inst-1',
        entityType: 'event',
      }),
    );
    expect(result.holidayPredefinedClassIds).toEqual(['c1', 'c2']);
  });

  it('makes a Society event in the Society’s tenant, for the Owner only', async () => {
    const { service, insert, requireInstitution, forPrincipal } = build();
    await service.create(owner, { ...created, scope: 1, institutionId: undefined });
    expect(requireInstitution).not.toHaveBeenCalled();
    expect(forPrincipal).toHaveBeenCalled();
    expect(insert).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ scope: 1, institution_id: null }),
    );
    const refused = build();
    expect(
      await refusal(
        refused.service.create(admin, { ...created, scope: 1, institutionId: undefined }),
      ),
    ).toMatchObject({ status: 403, code: 'SCOPE_NOT_ALLOWED' });
    expect(refused.insert).not.toHaveBeenCalled();
  });

  it('checks the fields before anything is read or written', async () => {
    const { service, requireInstitution, insert } = build();
    expect(
      await refusal(service.create(owner, { ...created, endDate: '2026-12-01' })),
    ).toMatchObject({ fields: ['endDate'] });
    expect(
      await refusal(service.create(owner, { ...created, institutionId: undefined })),
    ).toMatchObject({ fields: ['institutionId'] });
    expect(requireInstitution).not.toHaveBeenCalled();
    expect(insert).not.toHaveBeenCalled();
  });

  it('does not look up classes for an event with none', async () => {
    const { service, requireAllShown, replaceClasses } = build();
    await service.create(owner, created);
    expect(requireAllShown).not.toHaveBeenCalled();
    expect(replaceClasses).toHaveBeenCalledWith(expect.anything(), 'event-new', 'society-1', []);
  });
  it('takes an uploaded picture for the Institution of the event, and shows its address', async () => {
    const { service, insert, requireUploaded } = build();
    const result = await service.create(owner, { ...created, imageFileId: 'file-1' });
    expect(requireUploaded).toHaveBeenCalledWith(
      expect.anything(),
      'file-1',
      { purpose: 10, institutionId: 'inst-1', uploadedBy: 'person-1' },
      'imageFileId',
    );
    expect(insert).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ image_file_id: 'file-1', preset_image_code: null }),
    );
    expect(result.image).toEqual({ id: 'file-1', url: 'https://files.test/public/file-1' });
  });

  it('takes a picture of any Institution for a Society event, and refuses a preset with it', async () => {
    const { service, requireUploaded, insert } = build();
    await service.create(owner, {
      title: 'Founders Day',
      startDate: '2026-12-22',
      endDate: '2026-12-22',
      durationLabel: '1 Day',
      scope: 1,
      imageFileId: 'file-1',
    });
    expect(requireUploaded).toHaveBeenCalledWith(
      expect.anything(),
      'file-1',
      expect.objectContaining({ institutionId: null }),
      'imageFileId',
    );
    insert.mockClear();
    expect(
      await refusal(
        service.create(owner, { ...created, imageFileId: 'file-1', presetImageCode: 'exam' }),
      ),
    ).toEqual({ status: 400, code: 'VALIDATION_FAILED', fields: ['presetImageCode'] });
    expect(insert).not.toHaveBeenCalled();
  });

  it('does not look up a file for an event with no picture of its own', async () => {
    const { service, requireUploaded } = build();
    await service.create(owner, { ...created, presetImageCode: 'exam' });
    expect(requireUploaded).not.toHaveBeenCalled();
  });
});

describe('EventService.update', () => {
  it('changes the fields sent, stamps the editor and writes one audit entry with before and after', async () => {
    const { service, update, record } = build();
    const result = await service.update(owner, 'event-1', edit({ title: 'Annual Day 2026' }));
    expect(update).toHaveBeenCalledWith(
      expect.anything(),
      'event-1',
      expect.objectContaining({ title: 'Annual Day 2026', updated_by: 'person-1' }),
    );
    expect(record).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        action: 'event.updated',
        institutionId: 'inst-1',
        before: expect.objectContaining({ title: 'Annual Day' }),
        after: expect.objectContaining({ title: 'Annual Day 2026' }),
      }),
    );
    expect(result.version).toBe(2);
  });

  it('puts an uploaded picture in place of the preset, checked as the Institution’s own', async () => {
    const { service, update, requireUploaded } = build(event({ preset_image_code: 'exam' }));
    const result = await service.update(owner, 'event-1', edit({ imageFileId: 'file-1' }));
    expect(requireUploaded).toHaveBeenCalledWith(
      expect.anything(),
      'file-1',
      { purpose: 10, institutionId: 'inst-1', uploadedBy: 'person-1' },
      'imageFileId',
    );
    expect(update).toHaveBeenCalledWith(
      expect.anything(),
      'event-1',
      expect.objectContaining({ image_file_id: 'file-1', preset_image_code: null }),
    );
    expect(result.image?.id).toBe('file-1');
  });

  it('does not check a picture the event already has, and clears it with null', async () => {
    const { service, update, requireUploaded } = build(event({ image_file_id: 'file-1' }));
    await service.update(
      owner,
      'event-1',
      edit({ imageFileId: 'file-1', title: 'Annual Day 2026' }),
    );
    expect(requireUploaded).not.toHaveBeenCalled();
    await service.update(owner, 'event-1', edit({ imageFileId: null }));
    expect(update).toHaveBeenLastCalledWith(
      expect.anything(),
      'event-1',
      expect.objectContaining({ image_file_id: null }),
    );
  });

  it('puts a preset in place of the upload, and refuses both together', async () => {
    const { service, update } = build(event({ image_file_id: 'file-1' }));
    await service.update(owner, 'event-1', edit({ presetImageCode: 'exam' }));
    expect(update).toHaveBeenCalledWith(
      expect.anything(),
      'event-1',
      expect.objectContaining({ image_file_id: null, preset_image_code: 'exam' }),
    );
    expect(
      await refusal(
        service.update(owner, 'event-1', edit({ presetImageCode: 'exam', imageFileId: 'file-2' })),
      ),
    ).toEqual({ status: 400, code: 'VALIDATION_FAILED', fields: ['presetImageCode'] });
  });

  it('writes nothing for a request that changes nothing', async () => {
    const { service, update, record, replaceClasses } = build(event({ title: 'Annual Day' }));
    const result = await service.update(
      owner,
      'event-1',
      edit({ title: 'Annual Day', venue: null }),
    );
    expect(update).not.toHaveBeenCalled();
    expect(record).not.toHaveBeenCalled();
    expect(replaceClasses).not.toHaveBeenCalled();
    expect(result.version).toBe(1);
  });

  it('answers a stale version before it asks who may change the event', async () => {
    const { service } = build(event({ scope: 1, institution_id: null, version: 3 }));
    expect(await refusal(service.update(admin, 'event-1', edit({ title: 'x' })))).toMatchObject({
      status: 409,
      code: 'VERSION_CONFLICT',
    });
  });

  it('lets an Admin change an Institution event, and refuses the Society’s without locking it', async () => {
    const mine = build();
    await mine.service.update(admin, 'event-1', edit({ title: 'x' }));
    expect(mine.find.mock.calls.map((call) => call[2] ?? false)).toEqual([false, true]);
    const society = build(event({ scope: 1, institution_id: null }));
    expect(
      await refusal(society.service.update(admin, 'event-1', edit({ title: 'x' }))),
    ).toMatchObject({
      status: 403,
      code: 'SCOPE_NOT_ALLOWED',
    });
    expect(society.find.mock.calls.map((call) => call[2] ?? false)).toEqual([false]);
    expect(society.update).not.toHaveBeenCalled();
  });

  it('checks who may change the event again once it is locked, as the scope may have been moved meanwhile', async () => {
    const { service, find, update } = build();
    find
      .mockResolvedValueOnce(event())
      .mockResolvedValueOnce(event({ scope: 1, institution_id: null }));
    expect(await refusal(service.update(admin, 'event-1', edit({ title: 'x' })))).toMatchObject({
      status: 403,
      code: 'SCOPE_NOT_ALLOWED',
    });
    expect(update).not.toHaveBeenCalled();
  });

  it('is 404 for an event that is gone or deactivated', async () => {
    expect(await refusal(build(null).service.update(owner, 'event-1', edit()))).toMatchObject({
      status: 404,
    });
    expect(
      await refusal(build(event({ status: 0 })).service.update(owner, 'event-1', edit())),
    ).toMatchObject({ status: 404 });
  });

  it('checks the event as it will be: dates against the stored ones, holiday fields against the stored holiday', async () => {
    const { service, update } = build(event({ start_date: '2026-12-22', end_date: '2026-12-24' }));
    expect(
      await refusal(service.update(owner, 'event-1', edit({ endDate: '2026-12-21' }))),
    ).toMatchObject({ fields: ['endDate'] });
    expect(
      await refusal(service.update(owner, 'event-1', edit({ isHoliday: true }))),
    ).toMatchObject({
      fields: ['holidayType', 'holidayForStudents'],
    });
    expect(update).not.toHaveBeenCalled();
  });

  it('replaces the classes only when the set changed, and looks up only those that are new', async () => {
    const { service, replaceClasses, requireAllShown } = build(
      event({ is_holiday: true, holiday_type: 1, holiday_for_students: true }),
      ['c1'],
    );
    await service.update(owner, 'event-1', edit({ holidayPredefinedClassIds: ['c1', 'c2'] }));
    expect(requireAllShown).toHaveBeenCalledWith(expect.anything(), 'predefined_classes', [
      { id: 'c2', field: 'holidayPredefinedClassIds[1]' },
    ]);
    expect(replaceClasses).toHaveBeenCalledWith(expect.anything(), 'event-1', 'society-1', [
      'c1',
      'c2',
    ]);
  });

  it('clears the holiday fields and classes when an event stops being a holiday', async () => {
    const { service, update, replaceClasses } = build(
      event({
        is_holiday: true,
        holiday_type: 2,
        holiday_for_students: true,
        holiday_for_staff: true,
      }),
      ['c1'],
    );
    await service.update(owner, 'event-1', edit({ isHoliday: false }));
    expect(update).toHaveBeenCalledWith(
      expect.anything(),
      'event-1',
      expect.objectContaining({
        is_holiday: false,
        holiday_type: null,
        holiday_for_students: false,
        holiday_for_staff: false,
      }),
    );
    expect(replaceClasses).toHaveBeenCalledWith(expect.anything(), 'event-1', 'society-1', []);
  });
});

describe('EventService.deactivate', () => {
  it('deactivates the event, stamps the editor and audits before and after', async () => {
    const { service, update, record } = build();
    expect(await service.deactivate(owner, 'event-1')).toEqual({ id: 'event-1', status: 0 });
    expect(update).toHaveBeenCalledWith(
      expect.anything(),
      'event-1',
      expect.objectContaining({ status: 0, updated_by: 'person-1' }),
    );
    expect(record).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ action: 'event.deactivated' }),
    );
  });

  it('is refused to an Admin for a Society event, and 404 when already deactivated', async () => {
    const society = build(event({ scope: 1, institution_id: null }));
    expect(await refusal(society.service.deactivate(admin, 'event-1'))).toMatchObject({
      status: 403,
      code: 'SCOPE_NOT_ALLOWED',
    });
    expect(
      await refusal(build(event({ status: 0 })).service.deactivate(owner, 'event-1')),
    ).toMatchObject({ status: 404 });
  });
});

describe('EventService.changeScope', () => {
  it('moves an Institution event to the Society and writes one audit entry', async () => {
    const { service, update, record, requireInstitution } = build();
    await service.changeScope(owner, 'event-1', { version: 1, scope: 1 });
    expect(update).toHaveBeenCalledWith(
      expect.anything(),
      'event-1',
      expect.objectContaining({ scope: 1, institution_id: null }),
    );
    expect(requireInstitution).not.toHaveBeenCalled();
    expect(record).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ action: 'event.scope_changed' }),
    );
  });

  it('refuses a move to an Institution other than the one its picture was uploaded for, and takes the Society', async () => {
    const { service, update, institutionOf } = build(event({ image_file_id: 'file-1' }));
    institutionOf.mockResolvedValue('inst-1');
    expect(
      await refusal(
        service.changeScope(owner, 'event-1', { version: 1, scope: 2, institutionId: 'inst-2' }),
      ),
    ).toEqual({ status: 400, code: 'VALIDATION_FAILED', fields: ['institutionId'] });
    expect(update).not.toHaveBeenCalled();
    await service.changeScope(owner, 'event-1', { version: 1, scope: 1 });
    expect(update).toHaveBeenCalledOnce();
  });

  it('moves a Society event to an Institution the Owner reaches', async () => {
    const { service, update, requireInstitution } = build(
      event({ scope: 1, institution_id: null }),
    );
    await service.changeScope(owner, 'event-1', { version: 1, scope: 2, institutionId: 'inst-2' });
    expect(requireInstitution).toHaveBeenCalledWith(owner, 'inst-2');
    expect(update).toHaveBeenCalledWith(
      expect.anything(),
      'event-1',
      expect.objectContaining({ scope: 2, institution_id: 'inst-2' }),
    );
  });

  it('writes nothing when the event is there already, and checks the pair and the version first', async () => {
    const same = build();
    await same.service.changeScope(owner, 'event-1', {
      version: 1,
      scope: 2,
      institutionId: 'inst-1',
    });
    expect(same.update).not.toHaveBeenCalled();
    expect(same.record).not.toHaveBeenCalled();
    expect(
      await refusal(same.service.changeScope(owner, 'event-1', { version: 1, scope: 2 })),
    ).toMatchObject({ fields: ['institutionId'] });
    expect(
      await refusal(same.service.changeScope(owner, 'event-1', { version: 7, scope: 1 })),
    ).toMatchObject({ status: 409 });
  });
});

describe('EventService, a parent’s reads', () => {
  it('reads in the tenant of their child, for the audiences of parents, without holidays for staff alone', async () => {
    const { service, list, childTenant, transaction, forPrincipal } = build();
    await service.list(parent, { studentId: 'child-1', from: '2026-12-01', to: '2026-12-31' });
    expect(childTenant).toHaveBeenCalledWith(parent, 'child-1');
    expect(forPrincipal).not.toHaveBeenCalled();
    expect(transaction).toHaveBeenCalledWith(childTenantValue, expect.any(Function));
    expect(list).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ audiences: [1, 2], forStudents: true }),
    );
  });

  it('needs the child, and takes no Institution and no year', async () => {
    const { service, childTenant } = build();
    expect(
      await refusal(service.list(parent, { from: '2026-12-01', to: '2026-12-31' })),
    ).toMatchObject({
      fields: ['studentId'],
    });
    expect(
      await refusal(
        service.list(parent, {
          studentId: 'child-1',
          institutionId: 'inst-1',
          academicYearId: 'year-1',
        }),
      ),
    ).toMatchObject({ fields: ['institutionId', 'academicYearId'] });
    expect(childTenant).not.toHaveBeenCalled();
  });

  it('is told 404, 423 or 403 for a child that is not open to them, as the child access says', async () => {
    const { service, childTenant } = build();
    childTenant.mockRejectedValue(AppException.notFound());
    expect(
      await refusal(
        service.list(parent, { studentId: 'child-1', from: '2026-12-01', to: '2026-12-31' }),
      ),
    ).toMatchObject({ status: 404 });
  });

  it('reads one event for a child, and has no child to name when it is staff', async () => {
    const { service, childTenant } = build(event({ audience: 2 }));
    expect((await service.get(parent, 'event-1', { studentId: 'child-1' })).canEdit).toBe(false);
    expect(childTenant).toHaveBeenCalledWith(parent, 'child-1');
    expect(await refusal(service.get(parent, 'event-1', {}))).toMatchObject({
      fields: ['studentId'],
    });
    expect(await refusal(service.get(owner, 'event-1', { studentId: 'child-1' }))).toMatchObject({
      fields: ['studentId'],
    });
    expect(
      await refusal(
        build(event({ audience: 3 })).service.get(parent, 'event-1', { studentId: 'child-1' }),
      ),
    ).toMatchObject({ status: 404 });
  });

  it('leaves out of a parent’s list what the classes of the child’s days do not cover', async () => {
    const built = build();
    const rows = [
      event(),
      ofSomeClasses('first', '2026-12-28', '2026-12-28'),
      // The longest is neither first nor last, so the days asked about are not those of one end of the list.
      ofSomeClasses('longest', '2026-12-30', '2027-01-30'),
      ofSomeClasses('last', '2027-01-04', '2027-01-09'),
    ];
    built.list.mockResolvedValue(rows);
    const limits = new Map([
      ['first', ['c1']],
      ['longest', ['c2']],
      ['last', ['c1']],
    ]);
    built.classesOf.mockResolvedValue(limits);
    const places = [{ classId: 'class-1', startDate: '2026-06-01', endDate: null }];
    built.childPlaces.mockResolvedValue(places);
    built.forPlaces.mockResolvedValue([rows[0]!, rows[2]!]);
    const result = await built.service.list(parent, {
      studentId: 'child-1',
      from: '2026-12-01',
      to: '2027-01-31',
    });
    expect(built.childPlaces).toHaveBeenCalledWith(expect.anything(), 'child-1', {
      from: '2026-12-28',
      to: '2027-01-30',
    });
    expect(built.forPlaces).toHaveBeenCalledWith(expect.anything(), rows, limits, places);
    expect((result.data as { id: string }[]).map((e) => e.id)).toEqual(['event-1', 'longest']);
  });

  it('asks where the child sat only for a holiday limited to classes, and never for staff', async () => {
    const plain = build();
    plain.classesOf.mockResolvedValue(new Map());
    await plain.service.list(parent, {
      studentId: 'child-1',
      from: '2026-12-01',
      to: '2026-12-31',
    });
    expect(plain.childPlaces).not.toHaveBeenCalled();
    const staff = build();
    staff.classesOf.mockResolvedValue(new Map([['event-1', ['c1']]]));
    await staff.service.list(teacher, { from: '2026-12-01', to: '2026-12-31' });
    expect(staff.childPlaces).not.toHaveBeenCalled();
    expect(staff.forPlaces).not.toHaveBeenCalled();
  });

  it('is 404 to a parent for a holiday of classes their child is not in, and staff still read it', async () => {
    const limited = ofSomeClasses('event-1', '2026-12-22', '2026-12-24');
    const built = build(limited, ['c2']);
    built.forPlaces.mockResolvedValue([]);
    expect(
      await refusal(built.service.get(parent, 'event-1', { studentId: 'child-1' })),
    ).toMatchObject({ status: 404 });
    expect(built.childPlaces).toHaveBeenCalledWith(expect.anything(), 'child-1', days);
    expect((await built.service.get(teacher, 'event-1', {})).id).toBe('event-1');
  });

  it('refuses a parent every change, and a staff list that names a child', async () => {
    const { service } = build();
    expect(
      await refusal(
        service.list(admin, { studentId: 'child-1', from: '2026-12-01', to: '2026-12-31' }),
      ),
    ).toMatchObject({
      fields: ['studentId'],
    });
  });
});

describe('EventService, the notice to the audience', () => {
  it('tells the staff and the parents of an event for everyone, once each, and not the person who made it', async () => {
    const { service, notify, staffUserIds, parentUserIds } = build();
    await service.create(owner, created);
    expect(staffUserIds).toHaveBeenCalledWith(expect.anything(), 'society-1', 'inst-1');
    expect(parentUserIds).toHaveBeenCalledWith(expect.anything(), 'inst-1', [], days);
    expect(notify).toHaveBeenCalledTimes(1);
    const [, notice, startedBy] = notify.mock.calls[0]!;
    expect(notice).toMatchObject({
      title: 'New event: Annual Day',
      institutionId: 'inst-1',
      tab: 2,
      target: { type: 3, id: 'event-new' },
    });
    expect(notice.receivers).toEqual([
      { userId: 'staff-1' },
      { userId: 'staff-2' },
      { userId: 'parent-1' },
    ]);
    expect(startedBy).toBe('person-1');
  });

  it('asks only for the group of the audience: parents for students and parents, staff for staff', async () => {
    const families = build();
    await families.service.create(owner, { ...created, audience: 2 });
    expect(families.staffUserIds).not.toHaveBeenCalled();
    expect(families.parentUserIds).toHaveBeenCalled();
    const staff = build();
    await staff.service.create(owner, { ...created, audience: 3 });
    expect(staff.parentUserIds).not.toHaveBeenCalled();
    expect(staff.staffUserIds).toHaveBeenCalled();
  });

  it('tells the whole Society for a Society event', async () => {
    const { service, staffUserIds, parentUserIds } = build();
    await service.create(owner, { ...created, scope: 1, institutionId: undefined });
    expect(staffUserIds).toHaveBeenCalledWith(expect.anything(), 'society-1', null);
    expect(parentUserIds).toHaveBeenCalledWith(expect.anything(), null, [], days);
  });

  it('limits the parents of a holiday for students to its classes, and leaves out parents for a holiday for staff alone', async () => {
    const students = build();
    await students.service.create(owner, {
      ...created,
      isHoliday: true,
      holidayType: 2,
      holidayForStudents: true,
      holidayPredefinedClassIds: ['c1', 'c2'],
    });
    expect(students.parentUserIds).toHaveBeenCalledWith(
      expect.anything(),
      'inst-1',
      ['c1', 'c2'],
      days,
    );
    const staff = build();
    await staff.service.create(owner, {
      ...created,
      isHoliday: true,
      holidayType: 1,
      holidayForStaff: true,
    });
    expect(staff.parentUserIds).not.toHaveBeenCalled();
    expect(staff.notify.mock.calls[0]![1].title).toBe('Holiday: Annual Day');
  });

  it('sends nothing when nobody is left to tell', async () => {
    const { service, staffUserIds, parentUserIds, notify } = build();
    staffUserIds.mockResolvedValue(['person-1']);
    parentUserIds.mockResolvedValue([]);
    await service.create(owner, created);
    expect(notify).not.toHaveBeenCalled();
  });

  it('splits an audience larger than one notice may hold', async () => {
    const { service, notify, parentUserIds } = build();
    parentUserIds.mockResolvedValue(
      Array.from({ length: 5001 }, (_, n) => `parent-${n.toString()}`),
    );
    await service.create(owner, created);
    // Two staff and 5001 parents: 5003 people, in notices of at most 5000.
    expect(notify.mock.calls.map(([, notice]) => notice.receivers.length)).toEqual([5000, 3]);
  });

  it('tells of a change as an update with the new version, and of no change nothing', async () => {
    const changed = build();
    await changed.service.update(owner, 'event-1', { version: 1, title: 'Annual Day 2026' });
    expect(changed.notify.mock.calls[0]![1]).toMatchObject({
      title: 'Updated: Annual Day 2026',
      sourceKey: 'event:event-1:v2',
    });
    const same = build(event({ title: 'Annual Day' }));
    await same.service.update(owner, 'event-1', { version: 1, title: 'Annual Day' });
    expect(same.notify).not.toHaveBeenCalled();
  });

  it('tells nobody of a deactivated event or a moved scope that was no holiday', async () => {
    const { service, notify } = build();
    await service.deactivate(owner, 'event-1');
    await service.changeScope(owner, 'event-1', { version: 1, scope: 1 });
    expect(notify).not.toHaveBeenCalled();
  });
});

/** The notices among those sent that tell of a cancelled holiday. */
const cancellations = (notify: ReturnType<typeof build>['notify']) =>
  notify.mock.calls
    .map(([, notice]) => notice)
    .filter((notice) => notice.title.startsWith('Holiday cancelled'));

describe('EventService, the notice of a cancelled holiday', () => {
  const holiday = (fields: Partial<EventRow> = {}) =>
    event({
      is_holiday: true,
      holiday_type: 1,
      holiday_for_students: true,
      title: 'Annual Day',
      ...fields,
    });
  const reach = { institutionId: 'inst-1', predefinedClassIds: ['c9', 'c10'], days };

  function holidayOfTwoClasses(fields: Partial<EventRow> = {}) {
    const built = build(holiday(fields), ['c9', 'c10']);
    built.parentsLosingHoliday.mockResolvedValue(['parent-9', 'person-1']);
    return built;
  }

  it('tells the parents of a deleted holiday, but not the person who deleted it, and links nowhere', async () => {
    const { service, notify, parentsLosingHoliday } = holidayOfTwoClasses();
    await service.deactivate(owner, 'event-1');
    expect(parentsLosingHoliday).toHaveBeenCalledWith(expect.anything(), reach, null);
    expect(cancellations(notify)).toEqual([
      expect.objectContaining({
        title: 'Holiday cancelled: Annual Day',
        body: 'The holiday on 22 Dec 2026 to 24 Dec 2026 is cancelled for your child.',
        sourceKey: 'event:event-1:v2:cancelled',
        institutionId: 'inst-1',
        target: null,
        receivers: [{ userId: 'parent-9' }],
      }),
    ]);
  });

  it('tells the parents whose class a change takes off, apart from the update to the others', async () => {
    const { service, notify, parentsLosingHoliday } = holidayOfTwoClasses();
    await service.update(owner, 'event-1', edit({ holidayPredefinedClassIds: ['c10'] }));
    expect(parentsLosingHoliday).toHaveBeenCalledWith(expect.anything(), reach, {
      ...reach,
      predefinedClassIds: ['c10'],
    });
    expect(notify.mock.calls.map(([, notice]) => notice.sourceKey)).toEqual([
      'event:event-1:v2',
      'event:event-1:v2:cancelled',
    ]);
  });

  it('asks who is still off on the new days of a holiday that moves', async () => {
    const { service, parentsLosingHoliday } = holidayOfTwoClasses();
    await service.update(
      owner,
      'event-1',
      edit({ startDate: '2026-12-28', endDate: '2026-12-30' }),
    );
    expect(parentsLosingHoliday).toHaveBeenCalledWith(expect.anything(), reach, {
      ...reach,
      days: { from: '2026-12-28', to: '2026-12-30' },
    });
  });

  it('asks with no holiday left once it stops being one for students', async () => {
    const students = holidayOfTwoClasses({ holiday_for_staff: true });
    await students.service.update(
      owner,
      'event-1',
      edit({ holidayForStudents: false, holidayPredefinedClassIds: [] }),
    );
    expect(students.parentsLosingHoliday).toHaveBeenCalledWith(expect.anything(), reach, null);
    const none = holidayOfTwoClasses();
    await none.service.update(owner, 'event-1', edit({ isHoliday: false }));
    expect(none.parentsLosingHoliday).toHaveBeenCalledWith(expect.anything(), reach, null);
  });

  it('says nothing of the day off to anyone when only the audience of the notices changes', async () => {
    const { service, parentsLosingHoliday } = holidayOfTwoClasses();
    await service.update(owner, 'event-1', edit({ audience: 3 }));
    // The students still have the day off, so nobody loses it.
    expect(parentsLosingHoliday).toHaveBeenCalledWith(expect.anything(), reach, reach);
  });

  it('tells the other schools when a Society holiday moves to one Institution', async () => {
    const { service, parentsLosingHoliday, notify } = holidayOfTwoClasses({
      scope: 1,
      institution_id: null,
    });
    await service.changeScope(owner, 'event-1', {
      version: 1,
      scope: 2,
      institutionId: 'inst-1',
    });
    expect(parentsLosingHoliday).toHaveBeenCalledWith(
      expect.anything(),
      { ...reach, institutionId: null },
      reach,
    );
    expect(cancellations(notify)).toEqual([expect.objectContaining({ institutionId: null })]);
  });

  it.each([
    ['an event that was no holiday', event()],
    ['a holiday for staff alone', holiday({ holiday_for_students: false })],
    ['a holiday that parents were not told of', holiday({ audience: 3 })],
    ['a holiday that is over', holiday({ start_date: '2026-11-02', end_date: '2026-11-30' })],
  ])('tells nothing for %s', async (_name, current) => {
    const { service, parentsLosingHoliday, notify } = build(current);
    await service.deactivate(owner, 'event-1');
    expect(parentsLosingHoliday).not.toHaveBeenCalled();
    expect(notify).not.toHaveBeenCalled();
  });

  it('still tells of a holiday on its last day', async () => {
    const { service, parentsLosingHoliday } = build(
      holiday({ start_date: '2026-11-30', end_date: '2026-12-01' }),
    );
    await service.deactivate(owner, 'event-1');
    expect(parentsLosingHoliday).toHaveBeenCalled();
  });
});
