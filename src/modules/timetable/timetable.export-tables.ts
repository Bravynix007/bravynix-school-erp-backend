import { Injectable, type OnModuleInit } from '@nestjs/common';
import { ExportRegistry } from '../../platform/exports/index.js';

/** Timetable's tables in Super Admin's full Institution export (PLT-38, plan decision 2). */
@Injectable()
export class TimetableExportTables implements OnModuleInit {
  constructor(private readonly registry: ExportRegistry) {}

  onModuleInit(): void {
    this.registry.add('timetable', [
      { table: 'time_slots', purge: 'delete' },
      { table: 'timetable_entries', purge: 'delete' },
    ]);
  }
}
