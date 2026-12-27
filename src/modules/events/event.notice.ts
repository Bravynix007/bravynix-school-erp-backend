import { noticeText, type Notice } from '../../platform/notifications/index.js';
import type { EventRow } from './event.repository.js';
import { inboxTabOf } from './event.rules.js';

/** The screen a notice about an event opens (DDD 9.8). */
const EVENT_TARGET = 3;
/** The category of the notices about events and holidays (DDD 9.8). */
const EVENT_CATEGORY = 3;

/** What an audience is told: a new event, a change to one, or that a holiday no longer keeps their child at home. */
export type EventNoticeKind = 'created' | 'updated' | 'cancelled';

/**
 * The notice to the people an event is for (PRD 7.12, API design 10.26): the title, and the days and the place, which
 * are what the event screen shows and never more (SDD 18). Its key is the event and its version, so the notice of a
 * change is a new one, and the job that writes it can run twice without telling anyone twice. A cancelled holiday
 * opens nothing, as the people told may no longer read the event.
 */
export function eventNotice(
  event: EventRow,
  kind: EventNoticeKind,
  receivers: readonly string[],
): Notice {
  return {
    societyId: event.society_id,
    institutionId: event.institution_id,
    // A change can tell some people of the update and others of a cancellation: two notices, two keys.
    sourceKey: `event:${event.id}:v${event.version.toString()}${kind === 'cancelled' ? ':cancelled' : ''}`,
    occurredAt: kind === 'created' ? event.created_at : event.updated_at,
    category: EVENT_CATEGORY,
    tab: inboxTabOf(event.audience),
    ...noticeText('events.notice', {
      change: kind,
      isHoliday: event.is_holiday,
      title: event.title,
      startDate: event.start_date,
      endDate: event.end_date,
      venue: event.venue,
    }),
    target: kind === 'cancelled' ? null : { type: EVENT_TARGET, id: event.id },
    receivers: receivers.map((userId) => ({ userId })),
  };
}
