import { Injectable, type OnModuleInit } from '@nestjs/common';
import { sql, type RawBuilder, type SqlBool } from 'kysely';
import { ExportRegistry, type ExportScope } from '../../platform/exports/index.js';

const ofInstitution = (scope: ExportScope): RawBuilder<SqlBool> =>
  sql<boolean>`institution_id = ${scope.institutionId} or (institution_id is null and society_id = ${scope.societyId})`;

/** Events's tables in Super Admin's full Institution export (PLT-38, plan decision 2). */
@Injectable()
export class EventsExportTables implements OnModuleInit {
  constructor(private readonly registry: ExportRegistry) {}

  onModuleInit(): void {
    this.registry.add('events', [
      // The Institution's own events and the Society's, which its calendar shows too (holidays among them).
      { table: 'events', purge: 'delete', rows: ofInstitution },
      {
        table: 'event_holiday_classes',
        purge: 'delete',
        rows: (scope) =>
          sql<boolean>`event_id in (select id from events where ${ofInstitution(scope)})`,
      },
    ]);
  }
}
