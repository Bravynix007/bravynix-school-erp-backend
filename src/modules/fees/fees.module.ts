import { Module } from '@nestjs/common';
import { AcademicSetupModule } from '../academic-setup/index.js';
import { FeeAccountEditController } from './fee-account-edit.controller.js';
import { FeeAccountEditService } from './fee-account-edit.service.js';
import { FeeAccountRepository } from './fee-account.repository.js';
import { FeeAccounts } from './fee-accounts.js';
import { FeeAccountSync } from './fee-account.sync.js';
import { FeeReadController } from './fee-read.controller.js';
import { FeeReadService } from './fee-read.service.js';
import { FeeStructureController } from './fee-structure.controller.js';
import { FeeStructureRepository } from './fee-structure.repository.js';
import { FeeStructureService } from './fee-structure.service.js';

/** Fees (PRD 8): the fee structures of each Institution's academic year and the accounts of the students they bill. */
@Module({
  imports: [AcademicSetupModule],
  controllers: [FeeStructureController, FeeReadController, FeeAccountEditController],
  providers: [
    FeeStructureRepository,
    FeeAccountRepository,
    FeeAccountSync,
    FeeStructureService,
    FeeAccounts,
    FeeReadService,
    FeeAccountEditService,
  ],
  exports: [FeeAccounts],
})
export class FeesModule {}
