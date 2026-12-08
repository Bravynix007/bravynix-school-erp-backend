import { AppException } from '../../common/http/app-exception.js';
import { auditLogDays, auditLogFilterKey } from './audit-log-filter.js';

const refusal = () => {
  try {
    auditLogDays({ from: '2026-12-06', to: '2026-12-05' });
  } catch (error) {
    return error as AppException;
  }
  return undefined;
};

describe('auditLogDays', () => {
  it('turns whole days in India time into instants: the start of `from`, the start of the day after `to`', () => {
    const { from, until } = auditLogDays({ from: '2026-12-05', to: '2026-12-05' });
    expect(from?.toISOString()).toBe('2026-12-04T18:30:00.000Z');
    expect(until?.toISOString()).toBe('2026-12-05T18:30:00.000Z');
  });

  it('leaves a missing end open', () => {
    expect(auditLogDays({})).toEqual({ from: undefined, until: undefined });
    expect(auditLogDays({ from: '2026-12-05' }).until).toBeUndefined();
    expect(auditLogDays({ to: '2026-12-05' }).from).toBeUndefined();
  });

  it('refuses a `to` before `from`, naming `to`', () => {
    expect(refusal()).toMatchObject({
      status: 400,
      options: { errors: [{ field: 'to' }] },
    });
  });
});

describe('auditLogFilterKey', () => {
  it('names every filter, so a cursor cannot be used with other ones', () => {
    expect(
      auditLogFilterKey(
        {
          institutionId: 'i',
          actorId: 'a',
          action: 'x.y',
          entityType: 't',
          entityId: 'e',
          from: '2026-12-01',
          to: '2026-12-02',
          limit: 20,
        },
        's',
      ),
    ).toEqual({
      societyId: 's',
      institutionId: 'i',
      actorId: 'a',
      action: 'x.y',
      entityType: 't',
      entityId: 'e',
      from: '2026-12-01',
      to: '2026-12-02',
    });
    expect(auditLogFilterKey({ limit: 20 }, null)).toEqual({
      societyId: null,
      institutionId: null,
      actorId: null,
      action: null,
      entityType: null,
      entityId: null,
      from: null,
      to: null,
    });
  });
});
