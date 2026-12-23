import { Injectable, type OnModuleInit } from '@nestjs/common';
import { ExportRegistry } from '../../platform/exports/index.js';

/** Fees's tables in Super Admin's full Institution export (PLT-38, plan decision 2). */
@Injectable()
export class FeesExportTables implements OnModuleInit {
  constructor(private readonly registry: ExportRegistry) {}

  onModuleInit(): void {
    this.registry.add('fees', [
      { table: 'fee_structures' },
      { table: 'fee_structure_categories' },
      { table: 'fee_structure_instalments' },
      { table: 'student_fee_accounts' },
      { table: 'student_fee_account_lines' },
      { table: 'student_fee_instalments' },
      { table: 'fee_receipts' },
    ]);
  }
}
