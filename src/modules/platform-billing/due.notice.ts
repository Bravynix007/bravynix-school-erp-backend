import type { Notice } from '../../platform/notifications/index.js';

/** The category of platform dues (DDD 9.8) and the screen a notice about one opens: the due (DDD 9.8). */
const PLATFORM_DUES_CATEGORY = 10;
export const PLATFORM_DUE_TARGET = 11;
/** The tab of a notice for one person: "Only for you". */
const ONLY_FOR_YOU = 1;

/** A raised due, as far as its notice needs it. */
export interface RaisedDue {
  id: string;
  societyId: string;
  institutionId: string;
  institutionName: string;
  createdAt: Date;
}

/**
 * "Platform due raised" to the Society Owners (PRD 10), with the email that already goes. It names the Institution and
 * opens the due; the amount and the invoice number stay on that screen (SDD 18). Its key is the due, so a retry of the
 * raise writes nothing twice.
 */
export function dueRaisedNotice(due: RaisedDue, ownerIds: readonly string[]): Notice {
  return {
    societyId: due.societyId,
    institutionId: due.institutionId,
    sourceKey: `platform-due:${due.id}`,
    occurredAt: due.createdAt,
    category: PLATFORM_DUES_CATEGORY,
    tab: ONLY_FOR_YOU,
    title: 'New platform due',
    body: `A platform due was raised for ${due.institutionName}. Open Platform dues to see it.`,
    senderDisplayName: 'BravyNix',
    target: { type: PLATFORM_DUE_TARGET, id: due.id },
    receivers: ownerIds.map((userId) => ({ userId })),
  };
}
