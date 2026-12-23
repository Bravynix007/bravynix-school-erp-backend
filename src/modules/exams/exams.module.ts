import { Module } from '@nestjs/common';
import { NotificationsModule } from '../../platform/notifications/index.js';
import { AcademicSetupModule } from '../academic-setup/index.js';
import { DatesheetNotifier } from './datesheet.notifier.js';
import { DatesheetService } from './datesheet.service.js';
import { ExamPaperController } from './exam-paper.controller.js';
import { ExamPaperRepository } from './exam-paper.repository.js';
import { ExamPaperService } from './exam-paper.service.js';
import { ExamController } from './exam.controller.js';
import { ExamRepository } from './exam.repository.js';
import { ExamService } from './exam.service.js';
import { GradeBandController } from './grade-band.controller.js';
import { GradeBandRepository } from './grade-band.repository.js';
import { GradeBandService } from './grade-band.service.js';
import { MarksSheetAccess } from './marks-sheet.access.js';
import { MarksSheetListService } from './marks-sheet-list.service.js';
import { MarksSheetController } from './marks-sheet.controller.js';
import { MarksSheetNotifier } from './marks-sheet.notifier.js';
import { MarksSheetRepository } from './marks-sheet.repository.js';
import { MarksSheetService } from './marks-sheet.service.js';
import { ResultPublicationController } from './result-publication.controller.js';
import { ResultPublicationNotifier } from './result-publication.notifier.js';
import { ResultPublicationRepository } from './result-publication.repository.js';
import { ResultPublicationService } from './result-publication.service.js';
import { ResultController } from './result.controller.js';
import { StudentResultController } from './student-result.controller.js';
import { RecentResultsService } from './recent-results.service.js';
import { StudentResultService } from './student-result.service.js';
import { ResultService } from './result.service.js';
import { SectionResults } from './result-section.js';
import { ExamsExportTables } from './exams.export-tables.js';

/** Exams and results (PRD 7.11): the grade bands of each Institution, its exams and their papers. */
@Module({
  imports: [AcademicSetupModule, NotificationsModule],
  controllers: [
    GradeBandController,
    ExamController,
    ExamPaperController,
    MarksSheetController,
    ResultController,
    ResultPublicationController,
    StudentResultController,
  ],
  providers: [
    ExamsExportTables,
    GradeBandRepository,
    GradeBandService,
    ExamRepository,
    ExamService,
    ExamPaperRepository,
    ExamPaperService,
    DatesheetNotifier,
    DatesheetService,
    MarksSheetRepository,
    MarksSheetNotifier,
    MarksSheetService,
    MarksSheetListService,
    MarksSheetAccess,
    SectionResults,
    ResultService,
    ResultPublicationRepository,
    ResultPublicationNotifier,
    ResultPublicationService,
    StudentResultService,
    RecentResultsService,
  ],
  exports: [RecentResultsService, StudentResultService, ExamService],
})
export class ExamsModule {}
