import { Global, Module } from '@nestjs/common';
import { TenantAccessGate } from '../../common/auth/tenant-access-gate.js';
import { MastersModule } from '../masters/index.js';
import { AccessBlockRepository } from './access-block.repository.js';
import { AccessBlockService } from './access-block.service.js';
import { InstitutionDirectory } from './institution-directory.js';
import { InstitutionController } from './institution.controller.js';
import { InstitutionRepository } from './institution.repository.js';
import { InstitutionService } from './institution.service.js';
import { PlatformAccessBlockController } from './platform-access-block.controller.js';
import { PlatformInstitutionController } from './platform-institution.controller.js';
import { SocietyAccessBlockController } from './society-access-block.controller.js';
import { SocietyOwnerController } from './society-owner.controller.js';
import { SocietyDeletionRecords } from './society-deletion-records.js';
import { SocietyOwnerService } from './society-owner.service.js';
import { SocietyController } from './society.controller.js';
import { SocietyRepository } from './society.repository.js';
import { SocietyService } from './society.service.js';
import { ScopeService } from './scope.service.js';
import { TenancyAccessGate } from './tenancy-access-gate.js';
import { TenancyRepository } from './tenancy.repository.js';

/** Global so the policy guard in the common module finds the real block check. */
@Global()
@Module({
  imports: [MastersModule],
  controllers: [
    SocietyController,
    SocietyOwnerController,
    InstitutionController,
    PlatformInstitutionController,
    PlatformAccessBlockController,
    SocietyAccessBlockController,
  ],
  providers: [
    TenancyRepository,
    SocietyRepository,
    SocietyService,
    SocietyOwnerService,
    SocietyDeletionRecords,
    InstitutionRepository,
    InstitutionService,
    InstitutionDirectory,
    AccessBlockRepository,
    AccessBlockService,
    ScopeService,
    { provide: TenantAccessGate, useClass: TenancyAccessGate },
  ],
  exports: [ScopeService, TenantAccessGate, InstitutionDirectory, SocietyDeletionRecords],
})
export class TenancyModule {}
