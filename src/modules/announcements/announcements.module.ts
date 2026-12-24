import { Module } from '@nestjs/common';
import { IdempotencyModule } from '../../platform/idempotency/index.js';
import { IdentityModule } from '../../platform/identity/index.js';
import { NotificationsModule } from '../../platform/notifications/index.js';
import { AcademicSetupModule } from '../academic-setup/index.js';
import { AnnouncementController } from './announcement.controller.js';
import { AnnouncementRepository } from './announcement.repository.js';
import { AnnouncementService } from './announcement.service.js';
import { AnnouncementsExportTables } from './announcements.export-tables.js';
import { PlatformMessageController } from './platform-message.controller.js';
import { PlatformMessageRepository } from './platform-message.repository.js';
import { PlatformMessageService } from './platform-message.service.js';

/**
 * Announcements (PRD 7.17): one-way messages from admins and teachers to the people of a school, and from a Super
 * Admin to every school.
 */
@Module({
  imports: [AcademicSetupModule, IdempotencyModule, IdentityModule, NotificationsModule],
  controllers: [AnnouncementController, PlatformMessageController],
  providers: [
    AnnouncementsExportTables,
    AnnouncementRepository,
    AnnouncementService,
    PlatformMessageRepository,
    PlatformMessageService,
  ],
})
export class AnnouncementsModule {}
