import { Module } from '@nestjs/common';
import { NotificationsModule } from '../../platform/notifications/index.js';
import { AdmissionsModule } from '../admissions/index.js';
import { AdsModule } from '../ads/index.js';
import { AttendanceModule } from '../attendance/index.js';
import { DiaryModule } from '../diary/index.js';
import { EventsModule } from '../events/index.js';
import { FeesModule } from '../fees/index.js';
import { ExamsModule } from '../exams/index.js';
import { TimetableModule } from '../timetable/index.js';
import { HomeController } from './home.controller.js';
import { HomeService } from './home.service.js';

/**
 * The home screen (PRD 6.1): one read that composes the cards of the other modules; it owns no data (SDD 9.3). The
 * People module is global and provides the counts.
 */
@Module({
  imports: [
    NotificationsModule,
    AdmissionsModule,
    AdsModule,
    AttendanceModule,
    DiaryModule,
    EventsModule,
    ExamsModule,
    FeesModule,
    TimetableModule,
  ],
  controllers: [HomeController],
  providers: [HomeService],
})
export class HomeModule {}
