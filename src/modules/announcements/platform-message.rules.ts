import { ACCOUNT_CATEGORY, type Notice } from '../../platform/notifications/index.js';
import { ANNOUNCEMENT_TARGET } from './announcement.rules.js';

/** Who a platform message is for (DDD 9.8): the Super Admin picks one each time. */
export const PlatformAudience = {
  Owners: 1,
  Staff: 2,
  Everyone: 3,
} as const;
export type PlatformAudience = (typeof PlatformAudience)[keyof typeof PlatformAudience];

export const PLATFORM_AUDIENCES: readonly PlatformAudience[] = [1, 2, 3];

/** The name a phone and an inbox show as the sender. */
export const PLATFORM_SENDER = 'Bravynix ERP';

/** The "All" tab of the inbox, which every role has. */
const ALL_TAB = 2;

/** What the message says, the same in every Society. */
export interface PlatformMessageFields {
  id: string;
  title: string;
  body: string;
  occurredAt: Date;
}

/**
 * The notice of one Society's receivers. The key names the message alone, so a person of two Societies is told once.
 * It is an account message, which a person cannot switch off: a warning of downtime must reach everyone.
 */
export function platformMessageNotice(
  message: PlatformMessageFields,
  societyId: string,
  userIds: readonly string[],
): Notice {
  return {
    societyId,
    institutionId: null,
    sourceKey: `platform:${message.id}`,
    occurredAt: message.occurredAt,
    category: ACCOUNT_CATEGORY,
    tab: ALL_TAB,
    title: message.title,
    body: message.body,
    senderDisplayName: PLATFORM_SENDER,
    target: { type: ANNOUNCEMENT_TARGET, id: message.id },
    receivers: userIds.map((userId) => ({ userId })),
  };
}
