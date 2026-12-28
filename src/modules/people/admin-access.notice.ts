import { ACCOUNT_CATEGORY, noticeText, type Notice } from '../../platform/notifications/index.js';

/** The tab of a notice for one person: "Only for you". */
const ONLY_FOR_YOU = 1;

export interface AdminAccessChange {
  kind: 'granted' | 'revoked';
  societyId: string;
  institutionId: string;
  institutionName: string;
  staffMemberId: string;
  /** The person whose access it is. */
  userId: string;
  at: Date;
}

/**
 * "Granted or removed Institution Admin access" to the Teacher or Staff member it is about (PRD 10), with the mail that
 * already goes. It names the Institution and nothing else. Its key is the record, the Institution and the kind; its
 * time is the change, so a grant, a removal and a second grant are three notices.
 */
export function adminAccessNotice(change: AdminAccessChange): Notice {
  return {
    societyId: change.societyId,
    institutionId: change.institutionId,
    sourceKey: `admin-access:${change.kind}:${change.staffMemberId}:${change.institutionId}`,
    occurredAt: change.at,
    category: ACCOUNT_CATEGORY,
    tab: ONLY_FOR_YOU,
    ...noticeText('people.admin_access', {
      granted: change.kind === 'granted',
      institutionName: change.institutionName,
    }),
    receivers: [{ userId: change.userId }],
  };
}
