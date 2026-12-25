import { Global, Module } from '@nestjs/common';
import { IdempotencyModule } from '../idempotency/index.js';
import { JobsModule } from '../jobs/index.js';
import { ExportReader } from './export-reader.js';
import { ExportRegistry } from './export-registry.js';
import { ExportsController } from './exports.controller.js';
import { InstitutionExportProcessor } from './exports.processor.js';
import { ExportsRepository } from './exports.repository.js';
import { ExportsService } from './exports.service.js';
import { PlatformExportTables } from './platform-export-tables.js';

/**
 * Super Admin's full Institution export (PLT-38, PLT-50 to PLT-52; PRD decision 36). Global, because every business
 * module names its own tables to `ExportRegistry` when it starts.
 */
@Global()
@Module({
  imports: [IdempotencyModule, JobsModule],
  controllers: [ExportsController],
  providers: [
    ExportRegistry,
    ExportReader,
    ExportsRepository,
    ExportsService,
    InstitutionExportProcessor,
    PlatformExportTables,
  ],
  exports: [ExportRegistry, ExportsService],
})
export class ExportsModule {}
