import { Module } from '@nestjs/common';
import { IdempotencyModule } from '../../platform/idempotency/index.js';
import { IdentityModule } from '../../platform/identity/index.js';
import { NotificationsModule } from '../../platform/notifications/index.js';
import { AcademicSetupModule } from '../academic-setup/index.js';
import { AnnouncementController } from './announcement.controller.js';
import { AnnouncementRepository } from './announcement.repository.js';
import { AnnouncementService } from './announcement.service.js';
import { AnnouncementsExportTables } from './announcements.export-tables.js';

/** Announcements (PRD 7.17): one-way messages from admins and teachers to the people of a school. */
@Module({
  imports: [AcademicSetupModule, IdempotencyModule, IdentityModule, NotificationsModule],
  controllers: [AnnouncementController],
  providers: [AnnouncementsExportTables, AnnouncementRepository, AnnouncementService],
})
export class AnnouncementsModule {}
