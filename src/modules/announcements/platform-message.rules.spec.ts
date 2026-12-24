import { checkNotice } from '../../platform/notifications/index.js';
import { platformMessageNotice } from './platform-message.rules.js';

const id = (n: number) => `0198f0a0-0000-7000-8000-${n.toString().padStart(12, '0')}`;
const message = {
  id: id(1),
  title: 'Maintenance',
  body: 'Down on Sunday.',
  occurredAt: new Date('2026-12-24T08:00:00.000Z'),
};

describe('platformMessageNotice', () => {
  it('is an account notice on the All tab that opens the message, with a key that names no Society', () => {
    const notice = platformMessageNotice(message, id(2), [id(3), id(4)]);
    expect(notice).toEqual({
      societyId: id(2),
      institutionId: null,
      sourceKey: `platform:${id(1)}`,
      occurredAt: message.occurredAt,
      category: 0,
      tab: 2,
      title: 'Maintenance',
      body: 'Down on Sunday.',
      senderDisplayName: 'Bravynix ERP',
      target: { type: 12, id: id(1) },
      receivers: [{ userId: id(3) }, { userId: id(4) }],
    });
    expect(() => checkNotice(notice)).not.toThrow();
  });
});
