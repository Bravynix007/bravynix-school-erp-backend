import type { Principal } from '../../common/auth/access-token-verifier.js';
import type { Clock } from '../../common/time/clock.js';
import type { AppConfig } from '../../config/app-config.js';
import type { DatabaseService } from '../../platform/database/index.js';
import type { ChildContexts } from '../../platform/tenancy/index.js';
import type { AiChatMessageRow, AiChatRepository } from './ai-chat.repository.js';
import { AiService } from './ai.service.js';
import type { ChildFacts } from './child-facts.js';
import type { ChildSummaryService } from './child-summary.service.js';

/** Any read the service makes: the test says what each answers. */
type Reader = (...args: never[]) => Promise<unknown>;

const parent = { personId: 'parent-1', roleCode: 5 } as Principal;
const message = (id: string, sender: number, content: string): AiChatMessageRow =>
  ({
    id,
    sender,
    content,
    created_at: new Date('2026-11-17T04:00:00Z'),
  }) as AiChatMessageRow;

function build(rows: AiChatMessageRow[] = []) {
  const tenant = { personId: 'parent-1', roleCode: 5, childIds: ['child-1'] };
  const of = vi.fn<Reader>().mockResolvedValue({ tenant });
  const transaction = vi.fn<(tenant: unknown, work: (tx: object) => unknown) => unknown>(
    (_tenant, work) => work({}),
  );
  const messagesOn = vi.fn<Reader>().mockResolvedValue(rows);
  const questionsOn = vi.fn<Reader>().mockResolvedValue(0);
  const factsOf = vi.fn<Reader>();
  const service = new AiService(
    { transaction } as unknown as DatabaseService,
    { of } as unknown as ChildContexts,
    { messagesOn, questionsOn } as unknown as AiChatRepository,
    { factsOf } as unknown as ChildSummaryService,
    { env: { AI_DAILY_QUESTION_LIMIT: 20 } } as unknown as AppConfig,
    { todayIst: () => '2026-11-17' } as unknown as Clock,
  );
  return { service, of, transaction, messagesOn, questionsOn, factsOf, tenant };
}

describe('AiService', () => {
  it('reads the caller’s chat of today in the tenant of the child, and counts the questions left', async () => {
    const { service, transaction, messagesOn, questionsOn, tenant } = build([
      message('m1', 1, 'Question'),
      message('m2', 2, 'Answer'),
      message('m3', 1, 'Another'),
    ]);
    // Two guardians asked 2 questions each: the limit is the child's, so 4 are counted.
    questionsOn.mockResolvedValue(4);
    const chat = await service.today(parent, 'child-1');
    expect(questionsOn).toHaveBeenCalledWith(expect.anything(), 'child-1', '2026-11-17');
    expect(transaction).toHaveBeenCalledWith(tenant, expect.any(Function));
    expect(messagesOn).toHaveBeenCalledWith(expect.anything(), 'child-1', 'parent-1', '2026-11-17');
    expect(chat).toMatchObject({ date: '2026-11-17', dailyLimit: 20, remainingToday: 16 });
    expect(chat.messages.map((m) => m.sender)).toEqual(['user', 'assistant', 'user']);
  });

  it('never reports fewer than none left', async () => {
    const { service, questionsOn } = build();
    questionsOn.mockResolvedValue(25);
    expect((await service.today(parent, 'child-1')).remainingToday).toBe(0);
  });

  it('suggests questions from the facts of the child', async () => {
    const { service, factsOf } = build();
    factsOf.mockResolvedValue({
      today: '2026-11-17',
      attendance: null,
      results: null,
      upcomingExams: [{ name: 'T', startDate: '2026-11-18', endDate: '2026-11-19' }],
      homework: null,
      fees: null,
      timetable: null,
      events: null,
      stars: null,
      className: null,
    } satisfies ChildFacts);
    const { suggestions } = await service.suggestions(parent, 'child-1');
    expect(suggestions[0]).toBe('When is my next exam?');
  });
});
