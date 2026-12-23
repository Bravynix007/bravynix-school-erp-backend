import { Injectable, type OnModuleInit } from '@nestjs/common';
import { PLATFORM_ONLY_FIELDS } from '../../platform/audit/index.js';
import { ExportRegistry } from '../../platform/exports/index.js';

/** Platform billing's tables in Super Admin's full Institution export (PLT-38, plan decision 2). */
@Injectable()
export class PlatformBillingExportTables implements OnModuleInit {
  constructor(private readonly registry: ExportRegistry) {}

  onModuleInit(): void {
    this.registry.add(
      'platform-billing',
      // The rates and dues BravyNix charged the Institution: the school's own invoices, less the notes only the Super
      // Admin reads (API design 10.22).
      [
        {
          table: 'institution_price_rates',
          omit: PLATFORM_ONLY_FIELDS.institution_price_rates.columns,
        },
        { table: 'platform_dues', omit: PLATFORM_ONLY_FIELDS.platform_dues.columns },
      ],
    );
  }
}
