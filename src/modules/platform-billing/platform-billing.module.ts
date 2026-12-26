import { Global, Module } from '@nestjs/common';
import { IdempotencyModule } from '../../platform/idempotency/index.js';
import { NotificationsModule } from '../../platform/notifications/index.js';
import { NumberingModule } from '../../platform/numbering/index.js';
import { SocietyDues } from '../../platform/tenancy/index.js';
import { DueFigures } from './due-figures.js';
import { DueProofRepository } from './due-proof.repository.js';
import { DueProofService } from './due-proof.service.js';
import { DueProofs } from './due-proofs.js';
import { DueReceipts } from './due-receipts.js';
import { DueRepository } from './due.repository.js';
import { DueService } from './due.service.js';
import { OwnerDueController } from './owner-due.controller.js';
import { OwnerDueService } from './owner-due.service.js';
import { OwnerPriceRateController } from './owner-price-rate.controller.js';
import { OwnerPriceRateService } from './owner-price-rate.service.js';
import { PlatformDueProofController } from './platform-due-proof.controller.js';
import { PlatformDueController } from './platform-due.controller.js';
import { PlatformPriceRateController } from './platform-price-rate.controller.js';
import { PriceRateRepository } from './price-rate.repository.js';
import { PriceRateService } from './price-rate.service.js';
import { ReceiptContactsController } from './receipt-contacts.controller.js';
import { ReceiptContactsService } from './receipt-contacts.service.js';
import { ReceiptContacts } from './receipt-contacts.js';
import { PlatformBillingExportTables } from './platform-billing.export-tables.js';

/**
 * Platform billing (PRD 9.2, 9.3): what BravyNix charges each Institution. Rates and dues, and the Owner's view of them.
 * Global so that Tenancy, which may not import a business module, finds what it asks of billing (`SocietyDues`).
 */
@Global()
@Module({
  imports: [IdempotencyModule, NotificationsModule, NumberingModule],
  controllers: [
    PlatformPriceRateController,
    PlatformDueController,
    PlatformDueProofController,
    OwnerDueController,
    OwnerPriceRateController,
    ReceiptContactsController,
  ],
  providers: [
    PlatformBillingExportTables,
    PriceRateRepository,
    PriceRateService,
    DueRepository,
    DueService,
    DueProofRepository,
    DueProofs,
    DueProofService,
    DueReceipts,
    ReceiptContacts,
    ReceiptContactsService,
    OwnerDueService,
    OwnerPriceRateService,
    DueFigures,
    { provide: SocietyDues, useExisting: DueFigures },
  ],
  exports: [DueFigures, SocietyDues],
})
export class PlatformBillingModule {}
