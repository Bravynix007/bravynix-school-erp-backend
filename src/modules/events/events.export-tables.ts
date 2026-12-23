import { Injectable, type OnModuleInit } from '@nestjs/common';
import { sql } from 'kysely';
import { ExportRegistry } from '../../platform/exports/index.js';

/** Events's tables in Super Admin's full Institution export (PLT-38, plan decision 2). */
@Injectable()
export class EventsExportTables implements OnModuleInit {
  constructor(private readonly registry: ExportRegistry) {}

  onModuleInit(): void {
    this.registry.add('events', [
      // The Institution's own events; an event of the whole Society is the Society's.
      { table: 'events' },
      {
        table: 'event_holiday_classes',
        rows: (scope) =>
          sql<boolean>`event_id in (select id from events where institution_id = ${scope.institutionId})`,
      },
    ]);
  }
}
