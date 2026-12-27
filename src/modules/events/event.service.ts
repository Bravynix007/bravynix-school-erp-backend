import { Injectable } from '@nestjs/common';
import type { Principal } from '../../common/auth/access-token-verifier.js';
import { RoleCode } from '../../common/auth/roles.js';
import { ApiResult } from '../../common/http/api-result.js';
import { AppException } from '../../common/http/app-exception.js';
import { authorIdsOf } from '../../common/http/author-stamps.js';
import { changedColumns } from '../../common/http/changed-columns.js';
import { ErrorCode, FieldErrorCode } from '../../common/http/error-codes.js';
import { requireVersion } from '../../common/http/require-version.js';
import { newId } from '../../common/ids/ids.js';
import { Clock } from '../../common/time/clock.js';
import { fieldError } from '../../common/validation/field-error.js';
import { parentReadErrors, staffReadErrors } from '../../common/validation/parent-read.js';
import { AuditService, type AuditValues } from '../../platform/audit/index.js';
import {
  DatabaseService,
  insertStamp,
  updateStamp,
  type TenantContext,
  type Tx,
} from '../../platform/database/index.js';
import { FileDirectory, FilePurpose } from '../../platform/files/index.js';
import { PersonDirectory } from '../../platform/identity/index.js';
import { MAX_RECEIVERS, Notifications } from '../../platform/notifications/index.js';
import { MasterReferences } from '../../platform/masters/index.js';
import { ChildContexts, ScopeService } from '../../platform/tenancy/index.js';
import { AcademicYearDirectory } from '../academic-setup/index.js';
import type {
  ChangeEventScopeDto,
  CreateEventDto,
  GetEventQueryDto,
  ListEventsQueryDto,
  UpdateEventDto,
} from './event.dto.js';
import {
  EventRepository,
  type EventChanges,
  type EventFilter,
  type EventRow,
} from './event.repository.js';
import { EventPeople, type HolidayReach } from './event-people.js';
import { eventNotice, type EventNoticeKind } from './event.notice.js';
import { eventResource, type EventResource } from './event.resource.js';
import { HolidayCalendar } from './holiday-calendar.js';
import {
  EventScope,
  audienceGroups,
  checkEventFields,
  checkRange,
  checkScope,
  mayEdit,
  parentsAreTold,
  pictureAfter,
  visibleAudiences,
  type EventFields,
} from './event.rules.js';

/** What the audit log keeps of an event. */
function auditView(row: EventRow, classIds: readonly string[]): AuditValues {
  return {
    title: row.title,
    scope: row.scope,
    institutionId: row.institution_id,
    startDate: row.start_date,
    endDate: row.end_date,
    durationLabel: row.duration_label,
    audience: row.audience,
    presetImageCode: row.preset_image_code,
    imageFileId: row.image_file_id,
    isHoliday: row.is_holiday,
    holidayType: row.holiday_type,
    holidayForStudents: row.holiday_for_students,
    holidayForStaff: row.holiday_for_staff,
    holidayPredefinedClassIds: [...classIds],
    status: row.status,
  };
}

const sameSet = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((id) => b.includes(id));

/** The students the event keeps at home; null when it is no holiday for students. */
function holidayReach(event: EventRow, classIds: readonly string[]): HolidayReach | null {
  if (!event.is_holiday || !event.holiday_for_students) return null;
  return {
    institutionId: event.institution_id,
    predefinedClassIds: classIds,
    days: { from: event.start_date, to: event.end_date },
  };
}

/**
 * EVT-01 to EVT-06 (API design 9.10, 10.26, PRD 7.12): the calendar of a Society and its Institutions. The Owner makes
 * and changes every event and moves it between the Society and an Institution; an Institution Admin makes and changes
 * the events of their own Institutions; teachers and staff read what is for everyone or for staff.
 */
@Injectable()
export class EventService {
  constructor(
    private readonly database: DatabaseService,
    private readonly events: EventRepository,
    private readonly scopes: ScopeService,
    private readonly masters: MasterReferences,
    private readonly years: AcademicYearDirectory,
    private readonly people: PersonDirectory,
    private readonly audit: AuditService,
    private readonly notifications: Notifications,
    private readonly audience: EventPeople,
    private readonly children: ChildContexts,
    private readonly files: FileDirectory,
    private readonly holidays: HolidayCalendar,
    private readonly clock: Clock,
  ) {}

  /**
   * EVT-01: the events with a day in a span of dates, or in an academic year of one Institution, earliest first. What
   * the caller reads is the Society's and their Institutions' events, for the audiences their role is told about;
   * naming an Institution narrows it to the Society-wide events and that Institution's.
   */
  async list(principal: Principal, query: ListEventsQueryDto): Promise<ApiResult<EventResource[]>> {
    const parent = principal.roleCode === RoleCode.StudentParent;
    const tenant = await this.readTenant(principal, query);
    const { rows, classes, images } = await this.database.transaction(tenant, async (tx) => {
      const span = await this.span(tx, query);
      const found = await this.events.list(tx, {
        ...span,
        holidaysOnly: query.holidays === true,
        audiences: visibleAudiences(principal.roleCode),
        forStudents: parent,
      });
      const limits = await this.events.classesOf(
        tx,
        found.map((row) => row.id),
      );
      const shown = parent ? await this.forChild(tx, query.studentId!, found, limits) : found;
      return { rows: shown, classes: limits, images: await this.imagesOf(tx, shown) };
    });
    const people = await this.people.describe(authorIdsOf(rows));
    return ApiResult.list(
      rows.map((row) =>
        eventResource(row, classes.get(row.id) ?? [], principal.roleCode, people, images),
      ),
      null,
    );
  }

  /**
   * EVT-03: one active event the caller reads; one that is not theirs, or not for their audience, is 404. A parent
   * names their child, and reads the Society's events and their child's Institution's for the parents' audiences,
   * without the holidays of classes the child is not in.
   */
  async get(principal: Principal, id: string, query: GetEventQueryDto): Promise<EventResource> {
    const tenant = await this.readTenant(principal, query);
    const found = await this.database.transaction(tenant, async (tx) => {
      const row = await this.events.find(tx, id);
      if (
        !row ||
        row.status === 0 ||
        !visibleAudiences(principal.roleCode).includes(row.audience) ||
        (principal.roleCode === RoleCode.StudentParent &&
          !parentsAreTold({
            isHoliday: row.is_holiday,
            holidayForStudents: row.holiday_for_students,
          }))
      ) {
        throw AppException.notFound();
      }
      const limits = await this.events.classesOf(tx, [id]);
      if (
        principal.roleCode === RoleCode.StudentParent &&
        (await this.forChild(tx, query.studentId!, [row], limits)).length === 0
      ) {
        throw AppException.notFound();
      }
      return { row, classIds: limits.get(id) ?? [], images: await this.imagesOf(tx, [row]) };
    });
    return this.resource(principal, found.row, found.classIds, found.images);
  }

  /**
   * EVT-02: an Owner makes either scope; an Admin only an Institution event of an Institution they administer (403
   * `SCOPE_NOT_ALLOWED` for the Society's). The classes a holiday names must exist and be shown.
   */
  async create(principal: Principal, body: CreateEventDto): Promise<EventResource> {
    const fields = this.requestFields(body);
    checkEventFields(fields);
    checkScope(body.scope, body.institutionId);
    if (body.scope === EventScope.Society && principal.roleCode !== RoleCode.SocietyOwner) {
      throw AppException.forbidden(ErrorCode.SCOPE_NOT_ALLOWED);
    }
    const { tenant, societyId } = await this.homeOf(principal, body.institutionId);
    const created = await this.database.transaction(tenant, async (tx) => {
      await this.requireClasses(tx, fields.holidayPredefinedClassIds, []);
      const picture = pictureAfter(
        { presetImageCode: null, imageFileId: null },
        { presetImageCode: body.presetImageCode, imageFileId: body.imageFileId },
      );
      if (picture.imageFileId !== null) {
        await this.requireImage(tx, principal, picture.imageFileId, body.institutionId ?? null);
      }
      const row = await this.events.insert(tx, {
        id: newId(),
        society_id: societyId,
        scope: body.scope,
        institution_id: body.institutionId ?? null,
        title: body.title,
        description: body.description ?? null,
        venue: body.venue ?? null,
        start_date: body.startDate,
        end_date: body.endDate,
        duration_label: body.durationLabel,
        audience: body.audience ?? 1,
        preset_image_code: picture.presetImageCode,
        image_file_id: picture.imageFileId,
        is_holiday: fields.isHoliday,
        holiday_type: fields.holidayType,
        holiday_for_students: fields.holidayForStudents,
        holiday_for_staff: fields.holidayForStaff,
        ...insertStamp(principal.personId),
      });
      await this.events.replaceClasses(tx, row.id, societyId, fields.holidayPredefinedClassIds);
      await this.record(tx, 'event.created', row, {
        after: auditView(row, fields.holidayPredefinedClassIds),
      });
      await this.announce(tx, principal, row, fields.holidayPredefinedClassIds, 'created');
      return {
        row,
        classIds: fields.holidayPredefinedClassIds.toSorted(),
        images: await this.imagesOf(tx, [row]),
      };
    });
    return this.resource(principal, created.row, created.classIds, created.images);
  }

  /**
   * EVT-04: `version` first, then who may change it (403 `SCOPE_NOT_ALLOWED` for an Admin and a Society event). A field
   * left out stays; marking an event not a holiday clears its holiday fields and classes. A change that changes
   * nothing writes nothing.
   */
  async update(principal: Principal, id: string, body: UpdateEventDto): Promise<EventResource> {
    const { tenant } = await this.societyOf(principal);
    const result = await this.database.transaction(tenant, async (tx) => {
      const current = await this.lockedForChange(tx, id, principal, body.version);
      const currentClasses = (await this.events.classesOf(tx, [id])).get(id) ?? [];
      const notHoliday = body.isHoliday === false;
      const fields: EventFields = {
        startDate: body.startDate ?? current.start_date,
        endDate: body.endDate ?? current.end_date,
        isHoliday: body.isHoliday ?? current.is_holiday,
        holidayType: notHoliday
          ? (body.holidayType ?? null)
          : body.holidayType === undefined
            ? current.holiday_type
            : body.holidayType,
        holidayForStudents: notHoliday
          ? (body.holidayForStudents ?? false)
          : (body.holidayForStudents ?? current.holiday_for_students),
        holidayForStaff: notHoliday
          ? (body.holidayForStaff ?? false)
          : (body.holidayForStaff ?? current.holiday_for_staff),
        holidayPredefinedClassIds: notHoliday
          ? (body.holidayPredefinedClassIds ?? [])
          : (body.holidayPredefinedClassIds ?? currentClasses),
      };
      checkEventFields(fields);
      const picture = pictureAfter(
        { presetImageCode: current.preset_image_code, imageFileId: current.image_file_id },
        { presetImageCode: body.presetImageCode, imageFileId: body.imageFileId },
      );
      const wanted: EventChanges = {
        title: body.title,
        description: body.description,
        venue: body.venue,
        start_date: body.startDate,
        end_date: body.endDate,
        duration_label: body.durationLabel,
        audience: body.audience,
        preset_image_code: picture.presetImageCode,
        image_file_id: picture.imageFileId,
        is_holiday: fields.isHoliday,
        holiday_type: fields.holidayType,
        holiday_for_students: fields.holidayForStudents,
        holiday_for_staff: fields.holidayForStaff,
      };
      const changes = changedColumns(current, wanted);
      const classesChanged = !sameSet(fields.holidayPredefinedClassIds, currentClasses);
      if (Object.keys(changes).length === 0 && !classesChanged) {
        return {
          row: current,
          classIds: currentClasses,
          images: await this.imagesOf(tx, [current]),
        };
      }
      await this.requireClasses(tx, fields.holidayPredefinedClassIds, currentClasses);
      if (picture.imageFileId !== null && picture.imageFileId !== current.image_file_id) {
        await this.requireImage(tx, principal, picture.imageFileId, current.institution_id);
      }
      const updated = await this.events.update(tx, id, {
        ...changes,
        ...updateStamp(principal.personId),
      });
      if (classesChanged) {
        await this.events.replaceClasses(
          tx,
          id,
          updated.society_id,
          fields.holidayPredefinedClassIds,
        );
      }
      await this.record(tx, 'event.updated', updated, {
        before: auditView(current, currentClasses),
        after: auditView(updated, fields.holidayPredefinedClassIds),
      });
      await this.announce(tx, principal, updated, fields.holidayPredefinedClassIds, 'updated');
      await this.announceCancelled(
        tx,
        principal,
        { event: current, classIds: currentClasses },
        { event: updated, classIds: fields.holidayPredefinedClassIds },
        updated,
      );
      return {
        row: updated,
        classIds: fields.holidayPredefinedClassIds.toSorted(),
        images: await this.imagesOf(tx, [updated]),
      };
    });
    return this.resource(principal, result.row, result.classIds, result.images);
  }

  /** EVT-05: deactivates; nothing is deleted. 404 when already deactivated. */
  async deactivate(principal: Principal, id: string): Promise<{ id: string; status: 0 }> {
    const { tenant } = await this.societyOf(principal);
    await this.database.transaction(tenant, async (tx) => {
      const current = await this.lockedForChange(tx, id, principal);
      const classIds = (await this.events.classesOf(tx, [id])).get(id) ?? [];
      const updated = await this.events.update(tx, id, {
        status: 0,
        ...updateStamp(principal.personId),
      });
      await this.record(tx, 'event.deactivated', updated, {
        before: auditView(current, classIds),
        after: auditView(updated, classIds),
      });
      await this.announceCancelled(tx, principal, { event: current, classIds }, null, updated);
    });
    return { id, status: 0 };
  }

  /**
   * EVT-06 (Owner only): moves an event between the Society (shown in every Institution; Admins can only view it) and
   * one Institution (that Institution's Admins can edit it). An Institution scope names an Institution the Owner reaches.
   */
  async changeScope(
    principal: Principal,
    id: string,
    body: ChangeEventScopeDto,
  ): Promise<EventResource> {
    checkScope(body.scope, body.institutionId);
    const { tenant } = await this.societyOf(principal);
    const result = await this.database.transaction(tenant, async (tx) => {
      const current = await this.activeRow(tx, id, true);
      requireVersion(current, body.version);
      const classIds = (await this.events.classesOf(tx, [id])).get(id) ?? [];
      const institutionId = body.scope === EventScope.Institution ? body.institutionId! : null;
      if (body.scope === current.scope && institutionId === current.institution_id) {
        return { row: current, classIds, images: await this.imagesOf(tx, [current]) };
      }
      if (institutionId !== null) await this.scopes.requireInstitution(principal, institutionId);
      // An Institution's event shows a picture of that Institution (as EVT-02 and EVT-04 ask): a move to another one asks
      // for the picture to be changed or removed first (400 INVALID_VALUE on institutionId).
      if (
        institutionId !== null &&
        current.image_file_id !== null &&
        (await this.files.institutionOf(tx, current.image_file_id)) !== institutionId
      ) {
        throw AppException.validation([fieldError('institutionId', FieldErrorCode.INVALID_VALUE)]);
      }
      const updated = await this.events.update(tx, id, {
        scope: body.scope,
        institution_id: institutionId,
        ...updateStamp(principal.personId),
      });
      await this.record(tx, 'event.scope_changed', updated, {
        before: auditView(current, classIds),
        after: auditView(updated, classIds),
      });
      await this.announceCancelled(
        tx,
        principal,
        { event: current, classIds },
        { event: updated, classIds },
        updated,
      );
      return { row: updated, classIds, images: await this.imagesOf(tx, [updated]) };
    });
    return this.resource(principal, result.row, result.classIds, result.images);
  }

  /**
   * The tenant a read runs in. A parent names their own child (400 `REQUIRED`) and reads in that child's scope, so
   * row-level security shows them the child's Society and Institution only; they may not choose an Institution or a
   * year. Everyone else reads their Society, narrowed to an Institution they reach when one is named, and has no child
   * to name (400 `FIELD_NOT_ALLOWED`).
   */
  private async readTenant(
    principal: Principal,
    query: Pick<ListEventsQueryDto, 'studentId' | 'institutionId' | 'academicYearId'>,
  ): Promise<TenantContext> {
    if (principal.roleCode === RoleCode.StudentParent) {
      const errors = parentReadErrors(query, ['institutionId', 'academicYearId']);
      if (errors.length > 0) throw AppException.validation(errors);
      return (await this.children.of(principal, query.studentId!)).tenant;
    }
    const errors = staffReadErrors(query);
    if (errors.length > 0) throw AppException.validation(errors);
    const scope = await this.scopes.forPrincipal(principal);
    if (scope.societyId === null) throw AppException.forbidden();
    return query.institutionId
      ? (await this.scopes.requireInstitution(principal, query.institutionId)).tenant
      : scope.tenant;
  }

  /**
   * What a parent reads for their child: a holiday limited to classes is left out unless the child is in one of them on
   * one of its days (PRD 7.12), as their attendance calendar and the holiday's notice have it.
   */
  private async forChild(
    tx: Tx,
    studentId: string,
    rows: readonly EventRow[],
    limits: ReadonlyMap<string, readonly string[]>,
  ): Promise<readonly EventRow[]> {
    const limited = rows.filter((row) => limits.has(row.id));
    if (limited.length === 0) return rows;
    const places = await this.audience.childPlaces(tx, studentId, {
      from: limited.map((row) => row.start_date).reduce((a, b) => (a < b ? a : b)),
      to: limited.map((row) => row.end_date).reduce((a, b) => (a > b ? a : b)),
    });
    return this.holidays.forPlaces(tx, rows, limits, places);
  }

  /** The days a list covers: the dates asked for, or the academic year named (400 `REQUIRED` for what is missing). */
  private async span(tx: Tx, query: ListEventsQueryDto): Promise<Pick<EventFilter, 'from' | 'to'>> {
    if (query.academicYearId !== undefined) {
      if (query.from !== undefined || query.to !== undefined) {
        throw AppException.validation([fieldError('from', FieldErrorCode.FIELD_NOT_ALLOWED)]);
      }
      if (query.institutionId === undefined) {
        throw AppException.validation([fieldError('institutionId', FieldErrorCode.REQUIRED)]);
      }
      const year = await this.years.openYear(tx, query.academicYearId, query.institutionId);
      if (!year) throw AppException.notFound();
      return { from: year.startDate, to: year.endDate };
    }
    const missing = [
      ...(query.from === undefined ? [fieldError('from', FieldErrorCode.REQUIRED)] : []),
      ...(query.to === undefined ? [fieldError('to', FieldErrorCode.REQUIRED)] : []),
    ];
    if (missing.length > 0) throw AppException.validation(missing);
    checkRange(query.from!, query.to!);
    return { from: query.from!, to: query.to! };
  }

  private requestFields(body: CreateEventDto): EventFields {
    return {
      startDate: body.startDate,
      endDate: body.endDate,
      isHoliday: body.isHoliday ?? false,
      holidayType: body.holidayType ?? null,
      holidayForStudents: body.holidayForStudents ?? false,
      holidayForStaff: body.holidayForStaff ?? false,
      holidayPredefinedClassIds: body.holidayPredefinedClassIds ?? [],
    };
  }

  /** The classes a holiday newly names must exist (404) and be shown (422 `REFERENCE_INACTIVE`). */
  private async requireClasses(
    tx: Tx,
    classIds: readonly string[],
    already: readonly string[],
  ): Promise<void> {
    const entries = classIds
      .map((id, index) => ({ id, field: `holidayPredefinedClassIds[${index.toString()}]` }))
      .filter((entry) => !already.includes(entry.id));
    if (entries.length > 0) await this.masters.requireAllShown(tx, 'predefined_classes', entries);
  }

  /** The Society the event is made in, and the tenant: narrowed to the Institution when it has one (404 if not theirs). */
  private async homeOf(
    principal: Principal,
    institutionId: string | undefined,
  ): Promise<{ tenant: TenantContext; societyId: string }> {
    if (institutionId !== undefined) {
      const context = await this.scopes.requireInstitution(principal, institutionId);
      return { tenant: context.tenant, societyId: context.societyId };
    }
    return this.societyOf(principal);
  }

  private async societyOf(
    principal: Principal,
  ): Promise<{ tenant: TenantContext; societyId: string }> {
    const scope = await this.scopes.forPrincipal(principal);
    if (scope.societyId === null) throw AppException.forbidden();
    return { tenant: scope.tenant, societyId: scope.societyId };
  }

  /** An Admin changes an Institution's event and not the Society's (403 `SCOPE_NOT_ALLOWED`). */
  private requireMayEdit(principal: Principal, row: EventRow): void {
    if (!mayEdit(principal.roleCode, row.scope)) {
      throw AppException.forbidden(ErrorCode.SCOPE_NOT_ALLOWED);
    }
  }

  /** The active event, locked when it is about to change; 404 when another Society's or an Institution out of scope (the database hides it), gone or deactivated. */
  private async activeRow(tx: Tx, id: string, lock = false): Promise<EventRow> {
    const row = await this.events.find(tx, id, lock);
    if (!row || row.status === 0) throw AppException.notFound();
    return row;
  }

  /**
   * The event an EVT-04 or EVT-05 changes, once the caller may: the `version` (when sent) first, then who may change it.
   * It is read before it is locked, because a lock needs the right to update and an Admin who may not would otherwise
   * be told 404 for a Society event they can see; what is locked is checked again.
   */
  private async lockedForChange(
    tx: Tx,
    id: string,
    principal: Principal,
    version?: number,
  ): Promise<EventRow> {
    const check = (row: EventRow) => {
      if (version !== undefined) requireVersion(row, version);
      this.requireMayEdit(principal, row);
    };
    check(await this.activeRow(tx, id));
    const row = await this.activeRow(tx, id, true);
    check(row);
    return row;
  }

  private async resource(
    principal: Principal,
    row: EventRow,
    classIds: readonly string[],
    images: ReadonlyMap<string, string>,
  ): Promise<EventResource> {
    return eventResource(
      row,
      classIds,
      principal.roleCode,
      await this.people.describe(authorIdsOf([row])),
      images,
    );
  }

  /** The public addresses of the pictures the events carry, by file ID. */
  private imagesOf(tx: Tx, rows: readonly EventRow[]): Promise<Map<string, string>> {
    return this.files.publicUrls(
      tx,
      rows.flatMap((row) => (row.image_file_id === null ? [] : [row.image_file_id])),
    );
  }

  /**
   * A new picture must be a Ready Event image the caller uploaded (404 when it is not theirs to see, 400
   * `INVALID_VALUE` for another kind of file, 422 `FILE_NOT_READY`). An Institution's event takes one uploaded for that
   * Institution; the Society's takes one of any Institution the caller reached.
   */
  private requireImage(
    tx: Tx,
    principal: Principal,
    fileId: string,
    institutionId: string | null,
  ): Promise<void> {
    return this.files.requireUploaded(
      tx,
      fileId,
      { purpose: FilePurpose.EventImage, institutionId, uploadedBy: principal.personId },
      'imageFileId',
    );
  }

  /**
   * Tells the people the event is for, in the transaction of the change (SDD 9.3 rule 4, PRD 7.12): the staff, the
   * parents, or both, of the Institution or of the whole Society, except the person who made the change. The parents
   * of a holiday limited to classes are those of children in those classes on its days, who are also the ones that read
   * it; a holiday for staff alone is not told to parents. A large audience is sent as several notices.
   */
  private async announce(
    tx: Tx,
    principal: Principal,
    event: EventRow,
    predefinedClassIds: readonly string[],
    kind: EventNoticeKind,
  ): Promise<void> {
    const groups = audienceGroups(event.audience);
    const [staff, parents] = await Promise.all([
      groups.staff
        ? this.audience.staffUserIds(tx, event.society_id, event.institution_id)
        : Promise.resolve([]),
      groups.parents &&
      parentsAreTold({
        isHoliday: event.is_holiday,
        holidayForStudents: event.holiday_for_students,
      })
        ? this.audience.parentUserIds(
            tx,
            event.institution_id,
            event.is_holiday && event.holiday_for_students ? predefinedClassIds : [],
            { from: event.start_date, to: event.end_date },
          )
        : Promise.resolve([]),
    ]);
    await this.send(tx, principal, event, kind, [...new Set([...staff, ...parents])]);
  }

  /** Sends a notice about the event to these people but the one who made the change, in as many as they need. */
  private async send(
    tx: Tx,
    principal: Principal,
    event: EventRow,
    kind: EventNoticeKind,
    people: readonly string[],
  ): Promise<void> {
    const receivers = people.filter((id) => id !== principal.personId);
    for (let from = 0; from < receivers.length; from += MAX_RECEIVERS) {
      await this.notifications.notify(
        tx,
        eventNotice(event, kind, receivers.slice(from, from + MAX_RECEIVERS)),
        principal.personId,
      );
    }
  }

  /**
   * Tells the parents who were told of a holiday when a change stops it keeping their child at home: it is deleted
   * (`after` null), stops being a holiday for students, no longer names their child's class, or leaves their
   * Institution (PRD 7.12). Nothing is said of a holiday that is already over.
   */
  private async announceCancelled(
    tx: Tx,
    principal: Principal,
    before: { event: EventRow; classIds: readonly string[] },
    after: { event: EventRow; classIds: readonly string[] } | null,
    changed: EventRow,
  ): Promise<void> {
    const was = holidayReach(before.event, before.classIds);
    if (
      was === null ||
      !audienceGroups(before.event.audience).parents ||
      was.days.to < this.clock.todayIst()
    ) {
      return;
    }
    const parents = await this.audience.parentsLosingHoliday(
      tx,
      was,
      after === null ? null : holidayReach(after.event, after.classIds),
    );
    // The notice speaks of the holiday they were told of, as the change that took it away left it.
    const told = { ...before.event, version: changed.version, updated_at: changed.updated_at };
    await this.send(tx, principal, told, 'cancelled', parents);
  }

  /** The entry carries the event's Institution when it has one (API design 20.3). */
  private record(
    tx: Tx,
    action: string,
    event: EventRow,
    values: { before?: AuditValues; after?: AuditValues },
  ): Promise<string> {
    return this.audit.record(tx, {
      action,
      institutionId: event.institution_id,
      societyId: event.society_id,
      entityType: 'event',
      entityId: event.id,
      ...values,
    });
  }
}
