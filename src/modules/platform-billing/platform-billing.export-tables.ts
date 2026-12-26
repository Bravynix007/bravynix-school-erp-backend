import { Injectable, type OnModuleInit } from '@nestjs/common';
import { sql } from 'kysely';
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
          purge: 'keep',
          // The rates that stand: a removed one is shown nowhere (DDD 9.10).
          rows: (scope) =>
            sql<boolean>`institution_id = ${scope.institutionId} and removed_at is null`,
          omit: [
            ...PLATFORM_ONLY_FIELDS.institution_price_rates.columns,
            'removed_at',
            'removed_by',
          ],
        },
        { table: 'platform_dues', purge: 'keep', omit: PLATFORM_ONLY_FIELDS.platform_dues.columns },
      ],
      {
        platform_due_proofs: {
          purge: 'delete',
          reason:
            'BravyNix’s proof that a due was paid: the Owners open in the app one they are shown',
        },
      },
    );
  }
}
