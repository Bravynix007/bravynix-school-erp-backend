import { Module } from '@nestjs/common';
import { AttendanceModule } from '../attendance/index.js';
import { DiaryModule } from '../diary/index.js';
import { EventsModule } from '../events/index.js';
import { ExamsModule } from '../exams/index.js';
import { FeesModule } from '../fees/index.js';
import { PeopleModule } from '../people/index.js';
import { TimetableModule } from '../timetable/index.js';
import { AppConfig } from '../../config/app-config.js';
import { AiAskService } from './ai-ask.service.js';
import { AiChatRepository } from './ai-chat.repository.js';
import { AiModel } from './ai-model.js';
import { AiSettingsRepository } from './ai-settings.repository.js';
import { FakeAiModel } from './fake-ai-model.js';
import { GenkitGeminiModel } from './genkit-gemini-model.js';
import { AiController } from './ai.controller.js';
import { AiService } from './ai.service.js';
import { ChildSummaryService } from './child-summary.service.js';

/** The AI assistant for students and parents (PRD 7.15): it answers from one child's summary, never from the open web. */
@Module({
  imports: [
    AttendanceModule,
    DiaryModule,
    EventsModule,
    ExamsModule,
    FeesModule,
    PeopleModule,
    TimetableModule,
  ],
  controllers: [AiController],
  providers: [
    AiChatRepository,
    AiSettingsRepository,
    AiService,
    AiAskService,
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
  exports: [AiModel],
})
export class AiModule {}
