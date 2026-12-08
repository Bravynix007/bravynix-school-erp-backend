import { Global, Module } from '@nestjs/common';
import { AuditLogReader } from './audit-log.reader.js';
import { AuditLogRepository } from './audit-log.repository.js';
import { AuditService } from './audit.service.js';

@Global()
@Module({
  providers: [AuditService, AuditLogRepository, AuditLogReader],
  exports: [AuditService, AuditLogRepository, AuditLogReader],
})
export class AuditModule {}
