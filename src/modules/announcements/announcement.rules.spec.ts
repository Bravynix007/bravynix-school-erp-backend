import {
  announcementNotice,
  audiencesOf,
  inboxTabOf,
  uniqueReceivers,
} from './announcement.rules.js';

const fields = {
  id: '0198f0a0-0000-7000-8000-000000000001',
  societyId: '0198f0a0-0000-7000-8000-000000000002',
  institutionId: '0198f0a0-0000-7000-8000-000000000003',
  audience: 1 as const,
  title: 'Holiday',
  body: 'School is shut on Monday',
  senderDisplayName: 'Asha Rao',
  occurredAt: new Date('2026-12-07T10:00:00.000Z'),
};

describe('audiencesOf', () => {
  it('lets an Owner and an Admin send to the three groups, one student and one staff member', () => {
    for (const role of [2, 3]) expect(audiencesOf(role)).toEqual([1, 2, 3, 5, 6]);
  });

  it('lets a teacher send to everyone of their Institution, a section, a student and a colleague', () => {
    expect(audiencesOf(4)).toEqual([1, 4, 5, 6]);
  });

  it('lets a parent, a Super Admin and a session with no role send nothing', () => {
    for (const role of [5, 1, null]) expect(audiencesOf(role)).toEqual([]);
  });
});

describe('inboxTabOf', () => {
  it('puts a group announcement in the tab of its group and a personal one in "Only for you"', () => {
    expect([1, 2, 3, 4, 5, 6].map((audience) => inboxTabOf(audience as 1))).toEqual([
      2, 3, 4, 1, 1, 1,
    ]);
  });
});

describe('announcementNotice', () => {
  it('keys the notice on the announcement and the Institution, so each Institution is told once', () => {
    const notice = announcementNotice(fields, [{ userId: 'u1', studentId: null }]);
    expect(notice).toMatchObject({
      sourceKey: `announcement:${fields.id}:${fields.institutionId}`,
      category: 8,
      tab: 2,
      title: 'Holiday',
      body: 'School is shut on Monday',
      senderDisplayName: 'Asha Rao',
      target: { type: 12, id: fields.id },
      occurredAt: fields.occurredAt,
    });
    expect(notice.receivers).toEqual([{ userId: 'u1', studentId: null }]);
  });
});

describe('uniqueReceivers', () => {
  it('tells each person once, with the first child named, and never the sender', () => {
    expect(
      uniqueReceivers(
        [
          { userId: 'p1', studentId: 's1' },
          { userId: 'me', studentId: null },
          { userId: 'p1', studentId: 's2' },
          { userId: 'p2', studentId: null },
        ],
        'me',
      ),
    ).toEqual([
      { userId: 'p1', studentId: 's1' },
      { userId: 'p2', studentId: null },
    ]);
  });
});
