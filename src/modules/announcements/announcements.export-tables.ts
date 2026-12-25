import { Injectable, type OnModuleInit } from '@nestjs/common';
import { ExportRegistry } from '../../platform/exports/index.js';

/** Announcements's tables in Super Admin's full Institution export (PLT-38, plan decision 2). */
@Injectable()
export class AnnouncementsExportTables implements OnModuleInit {
  constructor(private readonly registry: ExportRegistry) {}

  onModuleInit(): void {
    this.registry.add(
      'announcements',
      // The Institution's notices; each person's copy in the inbox is the platform's machinery.
      [{ table: 'announcements', purge: 'delete' }],
    );
  }
}
