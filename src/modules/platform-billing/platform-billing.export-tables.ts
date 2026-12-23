import { Injectable, type OnModuleInit } from '@nestjs/common';
import { ExportRegistry } from '../../platform/exports/index.js';

/** Platform billing's tables in Super Admin's full Institution export (PLT-38, plan decision 2). */
@Injectable()
export class PlatformBillingExportTables implements OnModuleInit {
  constructor(private readonly registry: ExportRegistry) {}

  onModuleInit(): void {
    this.registry.add(
      'platform-billing',
      // The rates and dues BravyNix charged the Institution: the school's own invoices.
      [{ table: 'institution_price_rates' }, { table: 'platform_dues' }],
    );
  }
}
