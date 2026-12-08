import { Module } from '@nestjs/common';
import { AuditLogController } from './audit-log.controller.js';
import { AuditLogService } from './audit-log.service.js';
import { PlatformAuditLogController } from './platform-audit-log.controller.js';
import { PlatformAuditLogService } from './platform-audit-log.service.js';

/** The audit log (PRD 7.16): what people changed, read by a Society's Owners (AUD-01) and by the Super Admin (PLT-37). */
@Module({
  controllers: [AuditLogController, PlatformAuditLogController],
  providers: [AuditLogService, PlatformAuditLogService],
})
export class AuditLogModule {}
