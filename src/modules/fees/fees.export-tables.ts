import { Injectable, type OnModuleInit } from '@nestjs/common';
import { ExportRegistry } from '../../platform/exports/index.js';

/** Fees's tables in Super Admin's full Institution export (PLT-38, plan decision 2). */
@Injectable()
export class FeesExportTables implements OnModuleInit {
  constructor(private readonly registry: ExportRegistry) {}

  onModuleInit(): void {
    this.registry.add('fees', [
      { table: 'fee_structures', purge: 'delete' },
      { table: 'fee_structure_categories', purge: 'delete' },
      { table: 'fee_structure_instalments', purge: 'delete' },
      { table: 'student_fee_accounts', purge: 'delete' },
      { table: 'student_fee_account_lines', purge: 'delete' },
      { table: 'student_fee_instalments', purge: 'delete' },
      { table: 'fee_receipts', purge: 'delete' },
      { table: 'fee_receipt_settings', purge: 'delete' },
    ]);
  }
}
