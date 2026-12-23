import { Injectable, type OnModuleInit } from '@nestjs/common';
import { ExportRegistry } from '../../platform/exports/index.js';

/** Exams's tables in Super Admin's full Institution export (PLT-38, plan decision 2). */
@Injectable()
export class ExamsExportTables implements OnModuleInit {
  constructor(private readonly registry: ExportRegistry) {}

  onModuleInit(): void {
    this.registry.add('exams', [
      { table: 'grade_bands' },
      { table: 'exams' },
      { table: 'exam_papers' },
      { table: 'marks_sheets' },
      { table: 'marks_sheet_lines' },
      { table: 'result_publications' },
      { table: 'published_results' },
    ]);
  }
}
