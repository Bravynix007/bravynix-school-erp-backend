import { checkNotice, englishReportReason } from '../../platform/notifications/index.js';
import { aiReportEmail, aiReportNotice, AI_REPORT_TARGET } from './ai-report.notice.js';
import { AiReportReason } from './ai.rules.js';

const news = {
  id: '5f1c0f0e-3c1b-4a7e-9f0e-0a6f3d0f8b11',
  societyId: '7a1c0f0e-3c1b-4a7e-9f0e-0a6f3d0f8b12',
  institutionId: '8b1c0f0e-3c1b-4a7e-9f0e-0a6f3d0f8b13',
  institutionName: 'Green Valley School',
  societyName: 'Green Valley Trust',
  reason: 2,
  createdAt: new Date('2026-11-17T05:00:00Z'),
};
const adminId = '9c1c0f0e-3c1b-4a7e-9f0e-0a6f3d0f8b14';

describe('the notice and the email of a new AI report', () => {
  it('is a well formed notice of category 9 that opens the report, to the admins named', () => {
    const notice = aiReportNotice(news, [adminId]);
    expect(() => checkNotice(notice)).not.toThrow();
    expect(notice).toMatchObject({
      category: 9,
      sourceKey: `ai-report:${news.id}`,
      target: { type: AI_REPORT_TARGET, id: news.id },
      receivers: [{ userId: adminId }],
      institutionId: news.institutionId,
    });
    expect(AI_REPORT_TARGET).toBe(10);
  });

  it('names the school and the reason and nothing the parent or the model wrote', () => {
    const notice = aiReportNotice({ ...news }, [adminId]);
    expect(notice.body).toContain('Green Valley School');
    expect(notice.body).toContain('Suspicious or unsafe');
    expect(JSON.stringify(notice)).not.toContain(news.societyName);
  });

  it('has words for every reason a parent can give', () => {
    expect(Object.values(AiReportReason).map(englishReportReason)).toEqual([
      'Wrong answer',
      'Suspicious or unsafe',
      'Other',
    ]);
  });

  it('emails a Super Admin the reason and the school, with no chat', () => {
    const email = aiReportEmail('sa@example.test', news);
    expect(email).toMatchObject({ to: 'sa@example.test', template: 'ai-report-new' });
    expect(email.text).toContain('Green Valley School (Green Valley Trust)');
    expect(email.text).toContain('Reason: Suspicious or unsafe');
  });
});
