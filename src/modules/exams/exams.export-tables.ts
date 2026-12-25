import { Injectable, type OnModuleInit } from '@nestjs/common';
import { ExportRegistry } from '../../platform/exports/index.js';

/** Exams's tables in Super Admin's full Institution export (PLT-38, plan decision 2). */
@Injectable()
export class ExamsExportTables implements OnModuleInit {
  constructor(private readonly registry: ExportRegistry) {}

  onModuleInit(): void {
    this.registry.add('exams', [
      { table: 'grade_bands', purge: 'delete' },
      { table: 'exams', purge: 'delete' },
      { table: 'exam_papers', purge: 'delete' },
      { table: 'marks_sheets', purge: 'delete' },
      { table: 'marks_sheet_lines', purge: 'delete' },
      { table: 'result_publications', purge: 'delete' },
      { table: 'published_results', purge: 'delete' },
    ]);
  }
}
