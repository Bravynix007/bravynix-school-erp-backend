import { Injectable, type OnModuleInit } from '@nestjs/common';
import { ExportRegistry } from '../../platform/exports/index.js';

/** Attendance's tables in Super Admin's full Institution export (PLT-38, plan decision 2). */
@Injectable()
export class AttendanceExportTables implements OnModuleInit {
  constructor(private readonly registry: ExportRegistry) {}

  onModuleInit(): void {
    this.registry.add('attendance', [
      { table: 'attendance_sessions', purge: 'delete' },
      { table: 'attendance_exceptions', purge: 'delete' },
    ]);
  }
}
