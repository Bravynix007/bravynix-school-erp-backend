import { Module } from '@nestjs/common';
import { AttendanceModule } from '../attendance/index.js';
import { DiaryModule } from '../diary/index.js';
import { EventsModule } from '../events/index.js';
import { ExamsModule } from '../exams/index.js';
import { FeesModule } from '../fees/index.js';
import { PeopleModule } from '../people/index.js';
import { TimetableModule } from '../timetable/index.js';
import { AppConfig } from '../../config/app-config.js';
import { NotificationsModule } from '../../platform/notifications/index.js';
import { AiAskService } from './ai-ask.service.js';
import { AiChatRepository } from './ai-chat.repository.js';
import { AiModel } from './ai-model.js';
import { AiSettingsRepository } from './ai-settings.repository.js';
import { FakeAiModel } from './fake-ai-model.js';
import { GenkitGeminiModel } from './genkit-gemini-model.js';
import { AiReportController } from './ai-report.controller.js';
import { AiReportRepository } from './ai-report.repository.js';
import { AiReportFigures, AiReportService } from './ai-report.service.js';
import { PlatformAiReportController } from './platform-ai-report.controller.js';
import { PlatformAiUsageController } from './platform-ai-usage.controller.js';
import { AiUsageRepository } from './ai-usage.repository.js';
import { AiUsageService } from './ai-usage.service.js';
import { AiController } from './ai.controller.js';
import { AiService } from './ai.service.js';
import { ChildSummaryService } from './child-summary.service.js';
import { AiExportTables } from './ai.export-tables.js';

/**
 * The AI assistant for students and parents (PRD 7.15): it answers from one child's summary, never from the open web;
 * a parent can report an answer, and Super Admin settles the reports.
 */
@Module({
  imports: [
    AttendanceModule,
    DiaryModule,
    EventsModule,
    ExamsModule,
    FeesModule,
    NotificationsModule,
    PeopleModule,
    TimetableModule,
  ],
  controllers: [
    AiController,
    AiReportController,
    PlatformAiReportController,
    PlatformAiUsageController,
  ],
  providers: [
    AiExportTables,
    AiChatRepository,
    AiSettingsRepository,
    AiService,
    AiAskService,
    AiReportRepository,
    AiReportService,
    AiReportFigures,
    AiUsageRepository,
    AiUsageService,
    ChildSummaryService,
    {
      provide: AiModel,
      inject: [AppConfig],
      useFactory: ({ env }: AppConfig): AiModel =>
        env.AI_DRIVER === 'gemini'
          ? new GenkitGeminiModel(env.GEMINI_API_KEY!, env.AI_MODEL)
          : new FakeAiModel(),
    },
  ],
  exports: [AiModel, AiReportFigures],
})
export class AiModule {}
