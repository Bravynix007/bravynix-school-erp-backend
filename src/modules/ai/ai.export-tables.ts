import { Injectable, type OnModuleInit } from '@nestjs/common';
import { ExportRegistry } from '../../platform/exports/index.js';

/**
 * The AI assistant's tables in Super Admin's full Institution export (PLT-38, plan decision 2). A reported answer and
 * its copy of the chat are a child's conversation (sensitivity R, DDD 15.5), so only a legal export writes them.
 */
@Injectable()
export class AiExportTables implements OnModuleInit {
  constructor(private readonly registry: ExportRegistry) {}

  onModuleInit(): void {
    this.registry.add(
      'ai',
      [
        { table: 'ai_institution_settings', purge: 'delete' },
        // What the questions cost BravyNix is the Super Admin's to read (PLT-46).
        { table: 'ai_usage_daily', purge: 'delete', omit: ['estimated_cost_inr'] },
        { table: 'ai_reports', purge: 'delete', sensitive: ['reported_answer', 'chat_copy'] },
      ],
      {
        ai_chat_messages: {
          purge: 'delete',
          reason:
            'Today’s chats only, readable by the parent who wrote them and cleared at midnight (PRD decision 23); a reported chat is in ai_reports',
        },
        ai_usage_events: {
          purge: 'delete',
          reason: 'Per-question cost log; the daily totals are in ai_usage_daily',
        },
        ai_question_reservations: {
          purge: 'delete',
          reason: 'Seconds-long holds on the monthly question cap',
        },
        ai_cap_notices: {
          purge: 'delete',
          reason: 'Which cap warnings were already sent this month',
        },
      },
    );
  }
}
