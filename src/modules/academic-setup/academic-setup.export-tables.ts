import { Injectable, type OnModuleInit } from '@nestjs/common';
import { sql } from 'kysely';
import { ExportRegistry } from '../../platform/exports/index.js';

/** Academic setup's tables in Super Admin's full Institution export (PLT-38, plan decision 2). */
@Injectable()
export class AcademicSetupExportTables implements OnModuleInit {
  constructor(private readonly registry: ExportRegistry) {}

  onModuleInit(): void {
    this.registry.add('academic-setup', [
      { table: 'academic_years', purge: 'delete' },
      { table: 'classes', purge: 'delete' },
      { table: 'sections', purge: 'delete' },
      // Subjects are kept for the whole Society, and every Institution of it uses them.
      {
        table: 'subjects',
        purge: 'delete',
        rows: (scope) => sql<boolean>`society_id = ${scope.societyId}`,
      },
    ]);
  }
}
