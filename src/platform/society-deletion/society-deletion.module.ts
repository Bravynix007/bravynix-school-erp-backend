import { Module } from '@nestjs/common';
import { ExportsModule } from '../exports/index.js';
import { FilesModule } from '../files/index.js';
import { JobsModule } from '../jobs/index.js';
import { SocietyDeletionController } from './society-deletion.controller.js';
import { SocietyDeletionRepository } from './society-deletion.repository.js';
import { SocietyDeletionRunner } from './society-deletion.runner.js';
import { SocietyDeletionService } from './society-deletion.service.js';
import { SocietyPurgeProcessor } from './society-purge.processor.js';

/**
 * The permanent deletion of a departed Society (PRD 9.10, DDD 14.4): PLT-61 to PLT-64, and the worker's part, which
 * queues and runs the purge. It sits above Tenancy, Exports and the rest, whose tables it asks them about.
 */
@Module({
  imports: [ExportsModule, FilesModule, JobsModule],
  controllers: [SocietyDeletionController],
  providers: [
    SocietyDeletionRepository,
    SocietyDeletionService,
    SocietyDeletionRunner,
    SocietyPurgeProcessor,
  ],
  exports: [SocietyDeletionRunner],
})
export class SocietyDeletionModule {}
