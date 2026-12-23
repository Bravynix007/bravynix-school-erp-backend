import { Module } from '@nestjs/common';
import { NumberingModule } from '../../platform/numbering/index.js';
import { JobsModule } from '../../platform/jobs/index.js';
import { NotificationsModule } from '../../platform/notifications/index.js';
import { EnquiryConversion } from './enquiry-conversion.js';
import { EnquiryController } from './enquiry.controller.js';
import { EnquiryReminderProcessor } from './enquiry-reminder.processor.js';
import { EnquiryReminderRunner } from './enquiry-reminder.runner.js';
import { EnquiryReminderSweep } from './enquiry-reminder.sweep.js';
import { EnquiryRepository } from './enquiry.repository.js';
import { EnquiryService } from './enquiry.service.js';
import { AdmissionsExportTables } from './admissions.export-tables.js';

/** Admissions (PRD 7.13): enquiries of prospective students, their follow-up, and the link to the student they become. */
@Module({
  imports: [NumberingModule, JobsModule, NotificationsModule],
  controllers: [EnquiryController],
  providers: [
    AdmissionsExportTables,
    EnquiryRepository,
    EnquiryService,
    EnquiryConversion,
    EnquiryReminderProcessor,
    EnquiryReminderSweep,
    EnquiryReminderRunner,
  ],
  exports: [EnquiryConversion, EnquiryReminderRunner, EnquiryService],
})
export class AdmissionsModule {}
