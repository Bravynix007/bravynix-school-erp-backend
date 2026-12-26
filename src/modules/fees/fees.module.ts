import { Module } from '@nestjs/common';
import { FilesModule } from '../../platform/files/index.js';
import { IdempotencyModule } from '../../platform/idempotency/index.js';
import { JobsModule } from '../../platform/jobs/index.js';
import { IdentityModule } from '../../platform/identity/index.js';
import { NotificationsModule } from '../../platform/notifications/index.js';
import { NumberingModule } from '../../platform/numbering/index.js';
import { AcademicSetupModule } from '../academic-setup/index.js';
import { FeeAccountEditController } from './fee-account-edit.controller.js';
import { FeeAccountEditService } from './fee-account-edit.service.js';
import { FeeAccountAccess } from './fee-account-access.js';
import { FeeAccountPaid } from './fee-account-paid.js';
import { FeeAccountRepository } from './fee-account.repository.js';
import { FeeAccounts } from './fee-accounts.js';
import { FeeAccountSync } from './fee-account.sync.js';
import { FeePaymentController } from './fee-payment.controller.js';
import { FeePaymentService } from './fee-payment.service.js';
import { FeeReminderProcessor } from './fee-reminder.processor.js';
import { FeeReminderRepository } from './fee-reminder.repository.js';
import { FeeReminderRunner } from './fee-reminder.runner.js';
import { FeeReminderSweep } from './fee-reminder.sweep.js';
import { FeeReadController } from './fee-read.controller.js';
import { FeeReadService } from './fee-read.service.js';
import { FeeSnapshot } from './fee-snapshot.js';
import { FeeReceiptRepository } from './fee-receipt.repository.js';
import { FeeReceiptHead } from './fee-receipt-head.js';
import { FeeReceiptSettingsController } from './fee-receipt-settings.controller.js';
import { FeeReceiptSettingsRepository } from './fee-receipt-settings.repository.js';
import { FeeReceiptSettingsService } from './fee-receipt-settings.service.js';
import { FeeReceiptService } from './fee-receipt.service.js';
import { FeeStructureController } from './fee-structure.controller.js';
import { FeeStructureRepository } from './fee-structure.repository.js';
import { FeeStructureService } from './fee-structure.service.js';
import { ReceiptPdfProcessor } from './receipt-pdf.processor.js';
import { FeesExportTables } from './fees.export-tables.js';

/** Fees (PRD 8): the fee structures of each Institution's academic year and the accounts of the students they bill. */
@Module({
  imports: [
    AcademicSetupModule,
    FilesModule,
    IdempotencyModule,
    IdentityModule,
    JobsModule,
    NotificationsModule,
    NumberingModule,
  ],
  controllers: [
    FeeStructureController,
    FeeReadController,
    FeeAccountEditController,
    FeePaymentController,
    FeeReceiptSettingsController,
  ],
  providers: [
    FeesExportTables,
    FeeStructureRepository,
    FeeAccountRepository,
    FeeAccountSync,
    FeeStructureService,
    FeeAccounts,
    FeeReadService,
    FeeSnapshot,
    FeeAccountEditService,
    FeeAccountAccess,
    FeeAccountPaid,
    FeeReceiptRepository,
    FeeReceiptSettingsRepository,
    FeeReceiptHead,
    FeeReceiptSettingsService,
    FeePaymentService,
    FeeReceiptService,
    ReceiptPdfProcessor,
    FeeReminderRepository,
    FeeReminderProcessor,
    FeeReminderSweep,
    FeeReminderRunner,
  ],
  exports: [FeeAccounts, FeeReminderRunner, FeeReadService, FeeSnapshot],
})
export class FeesModule {}
