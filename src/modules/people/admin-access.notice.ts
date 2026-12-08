import type { Notice } from '../../platform/notifications/index.js';

/** The category of account notices: never switched off, and they open no screen (DDD 9.8). */
const ACCOUNT_CATEGORY = 0;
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
  const granted = change.kind === 'granted';
  const name = change.institutionName || 'the school';
  return {
    societyId: change.societyId,
    institutionId: change.institutionId,
    sourceKey: `admin-access:${change.kind}:${change.staffMemberId}:${change.institutionId}`,
    occurredAt: change.at,
    category: ACCOUNT_CATEGORY,
    tab: ONLY_FOR_YOU,
    title: granted ? 'Admin access given' : 'Admin access removed',
    body: granted ? `You are now an Admin of ${name}.` : `You are no longer an Admin of ${name}.`,
    receivers: [{ userId: change.userId }],
  };
}
