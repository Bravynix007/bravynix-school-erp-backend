import { fitTitle, type Notice } from '../../platform/notifications/index.js';
import type { EventRow } from './event.repository.js';
import { formatDay } from '../../common/time/format-day.js';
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
  const created = event.is_holiday ? 'Holiday' : 'New event';
  const lead = { created, updated: 'Updated', cancelled: 'Holiday cancelled' }[kind];
  const days =
    event.start_date === event.end_date
      ? formatDay(event.start_date)
      : `${formatDay(event.start_date)} to ${formatDay(event.end_date)}`;
  const place = event.venue === null ? days : `${days} at ${event.venue}`;
  return {
    societyId: event.society_id,
    institutionId: event.institution_id,
    // A change can tell some people of the update and others of a cancellation: two notices, two keys.
    sourceKey: `event:${event.id}:v${event.version.toString()}${kind === 'cancelled' ? ':cancelled' : ''}`,
    occurredAt: kind === 'created' ? event.created_at : event.updated_at,
    category: EVENT_CATEGORY,
    tab: inboxTabOf(event.audience),
    title: fitTitle(`${lead}: ${event.title}`),
    body: kind === 'cancelled' ? `The holiday on ${days} is cancelled for your child.` : place,
    target: kind === 'cancelled' ? null : { type: EVENT_TARGET, id: event.id },
    receivers: receivers.map((userId) => ({ userId })),
  };
}
