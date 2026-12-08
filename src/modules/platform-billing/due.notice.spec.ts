import { checkNotice } from '../../platform/notifications/index.js';
import { dueRaisedNotice, PLATFORM_DUE_TARGET } from './due.notice.js';

const OWNER_1 = '0194f0b0-0000-7000-8000-000000000011';
const OWNER_2 = '0194f0b0-0000-7000-8000-000000000012';
const due = {
  id: '0194f0b0-0000-7000-8000-000000000001',
  societyId: '0194f0b0-0000-7000-8000-000000000002',
  institutionId: '0194f0b0-0000-7000-8000-000000000003',
  institutionName: 'Green Valley',
  createdAt: new Date('2026-12-08T04:00:00.000Z'),
};

describe('dueRaisedNotice (PRD 10)', () => {
  it('goes to every Owner, opens the due and says nothing of the amount', () => {
    const notice = dueRaisedNotice(due, [OWNER_1, OWNER_2]);
    expect(notice).toMatchObject({
      category: 10,
      sourceKey: `platform-due:${due.id}`,
      occurredAt: due.createdAt,
      target: { type: PLATFORM_DUE_TARGET, id: due.id },
      receivers: [{ userId: OWNER_1 }, { userId: OWNER_2 }],
    });
    expect(() => {
      checkNotice(notice);
    }).not.toThrow();
    expect(notice.body).toContain('Green Valley');
    expect(`${notice.title} ${notice.body}`).not.toMatch(/₹|\d{2,}/);
  });

  it('has no receivers when no Owner can be told', () => {
    expect(dueRaisedNotice(due, []).receivers).toEqual([]);
  });
});
