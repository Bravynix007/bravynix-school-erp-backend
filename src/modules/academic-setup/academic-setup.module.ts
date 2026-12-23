import { Module } from '@nestjs/common';
import { MastersModule } from '../../platform/masters/index.js';
import { AcademicYearDirectory } from './academic-year-directory.js';
import { AcademicYearController } from './academic-year.controller.js';
import { AcademicYearRepository } from './academic-year.repository.js';
import { AcademicYearService } from './academic-year.service.js';
import { ClassDirectory } from './class-directory.js';
import { ClassController, SectionController } from './class.controller.js';
import { ClassRepository } from './class.repository.js';
import { ClassService } from './class.service.js';
import { SectionDirectory } from './section-directory.js';
import { SectionRepository } from './section.repository.js';
import { SectionService } from './section.service.js';
import { SubjectDirectory } from './subject-directory.js';
import { SubjectController } from './subject.controller.js';
import { SubjectRepository } from './subject.repository.js';
import { SubjectService } from './subject.service.js';
import { AcademicSetupExportTables } from './academic-setup.export-tables.js';

/** Academic setup (PRD 7.2 to 7.4): the years, classes, sections and subjects of an Institution or Society. */
@Module({
  imports: [MastersModule],
  controllers: [AcademicYearController, SubjectController, ClassController, SectionController],
  providers: [
    AcademicSetupExportTables,
    AcademicYearRepository,
    AcademicYearService,
    SubjectRepository,
    SubjectService,
    SubjectDirectory,
    ClassRepository,
    ClassService,
    SectionRepository,
    SectionService,
    AcademicYearDirectory,
    SectionDirectory,
    ClassDirectory,
  ],
  exports: [SubjectDirectory, AcademicYearDirectory, SectionDirectory, ClassDirectory],
})
export class AcademicSetupModule {}
