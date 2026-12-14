import type { Principal } from '../../common/auth/access-token-verifier.js';
import { AppException } from '../../common/http/app-exception.js';
import { FixedClock } from '../../common/time/clock.js';
import type { AuditService } from '../../platform/audit/index.js';
import { PgErrorCode, type DatabaseService } from '../../platform/database/index.js';
import type {
  BackgroundMailer,
  GrantDirectory,
  PersonDirectory,
} from '../../platform/identity/index.js';
import type { Notifications } from '../../platform/notifications/index.js';
import type {
  ChildContexts,
  InstitutionDirectory,
  ScopeService,
} from '../../platform/tenancy/index.js';
import type { AiChatRepository } from './ai-chat.repository.js';
import type { AiReportRepository } from './ai-report.repository.js';
import { AiReportService } from './ai-report.service.js';

type Reader = (...args: never[]) => Promise<unknown>;

const parent = { personId: 'parent-1', roleCode: 5 } as Principal;
const superAdmin = { personId: 'sa-1', roleCode: 1, societyId: null } as unknown as Principal;
const NOW = '2026-11-17T05:00:00.000Z';
const message = (id: string, sender: number, content: string) => ({
  id,
  sender,
  content,
  created_at: new Date(NOW),
});

function build() {
  const context = {
    tenant: { personId: 'parent-1', roleCode: 5, childIds: ['child-1'] },
    societyId: 'society-1',
    institutionId: 'institution-1',
  };
  const transaction = vi.fn<(tenant: unknown, work: (tx: object) => unknown) => unknown>(
    (_tenant, work) => work({}),
  );
  const reported = vi.fn<Reader>().mockResolvedValue(false);
  const insert = vi.fn<Reader>().mockResolvedValue({ id: 'r1', created_at: new Date(NOW) });
  const platformOne = vi.fn<Reader>();
  const changeStatus = vi.fn<Reader>().mockResolvedValue(undefined);
  const messagesOn = vi
    .fn<Reader>()
    .mockResolvedValue([message('q1', 1, 'How is my attendance?'), message('a1', 2, 'Good.')]);
  const notify = vi.fn<Reader>().mockResolvedValue('job');
  const send = vi.fn<(message: { to: string }) => void>();
  const record = vi.fn<Reader>().mockResolvedValue(undefined);
  const superAdmins = vi.fn<Reader>().mockResolvedValue([
    { id: 'sa-1', email: 'one@example.test', accountStatus: 1 },
    { id: 'sa-2', email: 'two@example.test', accountStatus: 2 },
  ]);
  const service = new AiReportService(
    { transaction } as unknown as DatabaseService,
    { of: vi.fn<Reader>().mockResolvedValue(context) } as unknown as ChildContexts,
    {} as ScopeService,
    { messagesOn } as unknown as AiChatRepository,
    { reported, insert, platformOne, changeStatus } as unknown as AiReportRepository,
    {
      names: vi
        .fn<Reader>()
        .mockResolvedValue(
          new Map([['institution-1', { name: 'Green Valley', societyName: 'Trust' }]]),
        ),
    } as unknown as InstitutionDirectory,
    { describe: vi.fn<Reader>().mockResolvedValue(new Map()) } as unknown as PersonDirectory,
    {
      adminIdsOf: vi.fn<Reader>().mockResolvedValue(['owner-1', 'admin-1']),
      superAdmins,
    } as unknown as GrantDirectory,
    { notify } as unknown as Notifications,
    { send } as unknown as BackgroundMailer,
    { record } as unknown as AuditService,
    new FixedClock(NOW),
  );
  return {
    service,
    transaction,
    reported,
    insert,
    platformOne,
    changeStatus,
    notify,
    send,
    record,
  };
}

const reason = (promise: Promise<unknown>) =>
  promise.then(
    () => undefined,
    (e: unknown) => e as AppException,
  );

describe('AiReportService.report', () => {
  it('stores the chat up to the answer, queues the notice for the admins in scope and emails the active Super Admins', async () => {
    const { service, insert, notify, send } = build();
    const result = await service.report(parent, {
      studentId: 'child-1',
      messageId: 'a1',
      reason: 1,
    });
    expect(result.data).toMatchObject({ reportStatus: 1, createdAt: NOW });
    expect(insert).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        societyId: 'society-1',
        institutionId: 'institution-1',
        studentId: 'child-1',
        reporterUserId: 'parent-1',
        reportedMessageId: 'a1',
        reportedAnswer: 'Good.',
        comment: null,
        chatCopy: [expect.objectContaining({ id: 'q1' }), expect.objectContaining({ id: 'a1' })],
      }),
    );
    expect(notify).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        category: 9,
        receivers: [{ userId: 'owner-1' }, { userId: 'admin-1' }],
      }),
      'parent-1',
    );
    // The blocked Super Admin is not emailed.
    expect(send.mock.calls.map(([mail]) => mail.to)).toEqual(['one@example.test']);
  });

  it('is 404 for a message that is not an answer in today’s chat', async () => {
    const { service, insert, send } = build();
    for (const messageId of ['q1', 'nope']) {
      const error = await reason(
        service.report(parent, { studentId: 'child-1', messageId, reason: 1 }),
      );
      expect(error?.status).toBe(404);
    }
    expect(insert).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });

  it('is 409 ALREADY_REPORTED for an answer already reported, or reported at the same moment', async () => {
    const { service, reported, transaction, send } = build();
    reported.mockResolvedValue(true);
    expect(
      (await reason(service.report(parent, { studentId: 'child-1', messageId: 'a1', reason: 1 })))
        ?.code,
    ).toBe('ALREADY_REPORTED');
    reported.mockResolvedValue(false);
    transaction.mockRejectedValueOnce(
      Object.assign(new Error('duplicate'), {
        code: PgErrorCode.uniqueViolation,
        constraint: 'uq_ai_reports_message',
      }),
    );
    const race = await reason(
      service.report(parent, { studentId: 'child-1', messageId: 'a1', reason: 1 }),
    );
    expect([race?.status, race?.code]).toEqual([409, 'ALREADY_REPORTED']);
    expect(send).not.toHaveBeenCalled();
  });

  it('needs a comment for Other before it reads anything', async () => {
    const { service, transaction } = build();
    const error = await reason(
      service.report(parent, { studentId: 'child-1', messageId: 'a1', reason: 3 }),
    );
    expect(error?.status).toBe(400);
    expect(transaction).not.toHaveBeenCalled();
  });
});

const stored = (status: number, version = 1) => ({
  id: 'r1',
  version,
  society_id: 'society-1',
  institution_id: 'institution-1',
  student_id: 'child-1',
  reporter_user_id: 'parent-1',
  status_changed_by: null,
  report_status: status,
  reason: 1,
  comment: null,
  reported_answer: 'Good.',
  resolution_note: null,
  chat_purged_at: null,
  chat_copy: [],
  created_at: new Date(NOW),
  status_changed_at: null,
});

describe('AiReportService.changeStatus', () => {
  it('moves a report on, audits the change and answers the report as it now stands', async () => {
    const { service, platformOne, changeStatus, record } = build();
    platformOne
      .mockResolvedValueOnce(stored(1))
      .mockResolvedValueOnce(stored(1))
      .mockResolvedValueOnce({ ...stored(3, 2), reported_answer: null, resolution_note: 'Fine' });
    const result = await service.changeStatus(superAdmin, 'r1', {
      version: 1,
      reportStatus: 3,
      resolutionNote: 'Fine',
    });
    expect(changeStatus).toHaveBeenCalledWith(
      expect.anything(),
      'r1',
      expect.objectContaining({ reportStatus: 3, resolutionNote: 'Fine', by: 'sa-1' }),
    );
    expect(record).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        action: 'ai_report.change_status',
        societyId: 'society-1',
        institutionId: 'institution-1',
      }),
    );
    expect(result).toMatchObject({ reportStatus: 3, reportedAnswer: null });
  });

  it('refuses a stale version and a report that is already resolved, and writes nothing', async () => {
    const { service, platformOne, changeStatus } = build();
    platformOne.mockResolvedValue(stored(1, 3));
    const stale = await reason(
      service.changeStatus(superAdmin, 'r1', { version: 1, reportStatus: 2 }),
    );
    expect([stale?.status, stale?.code]).toEqual([409, 'VERSION_CONFLICT']);
    platformOne.mockResolvedValue(stored(3, 1));
    const final = await reason(
      service.changeStatus(superAdmin, 'r1', { version: 1, reportStatus: 2 }),
    );
    expect([final?.status, final?.code]).toEqual([409, 'INVALID_STATE']);
    expect(changeStatus).not.toHaveBeenCalled();
  });

  it('is 404 for an unknown report, and a note is needed to resolve before anything is read', async () => {
    const { service, platformOne, transaction } = build();
    platformOne.mockResolvedValue(undefined);
    expect(
      (await reason(service.changeStatus(superAdmin, 'r1', { version: 1, reportStatus: 2 })))
        ?.status,
    ).toBe(404);
    transaction.mockClear();
    expect(
      (await reason(service.changeStatus(superAdmin, 'r1', { version: 1, reportStatus: 3 })))
        ?.status,
    ).toBe(400);
    expect(transaction).not.toHaveBeenCalled();
  });
});
