import { Injectable, type OnModuleInit } from '@nestjs/common';
import { sql, type RawBuilder, type SqlBool } from 'kysely';
import { PLATFORM_ONLY_ENTITY_TYPES, withoutPlatformOnly } from '../audit/index.js';
import { ExportRegistry } from './export-registry.js';

/** Reference lists of the whole platform that the Institution's rows point at (DDD 8, masters). */
const MASTER_TABLES = [
  'countries',
  'states',
  'cities',
  'class_categories',
  'predefined_classes',
  'predefined_sections',
  'designations',
] as const;

const everyRow = (): RawBuilder<SqlBool> => sql<boolean>`true`;

/**
 * The platform's own tables in the full Institution export. Tenancy, Identity, Files and Audit sit below Exports and
 * cannot register themselves without a cycle, so Exports names their tables: the Institution's row and its classes on
 * offer, the platform's reference lists its rows point at (classes, places, designations), the role grants, the list
 * of its files (by name; the objects stay out, plan decision 2) and its audit trail (without the caller's address and
 * browser, which no endpoint returns either, API design 20.3, and without the billing notes only the Super Admin
 * reads). The job queue, stored answers, counters, inboxes, access blocks and the export runs themselves are the
 * platform's machinery.
 */
@Injectable()
export class PlatformExportTables implements OnModuleInit {
  constructor(private readonly registry: ExportRegistry) {}

  onModuleInit(): void {
    this.registry.add(
      'platform',
      [
        {
          table: 'institutions',
          purge: 'tombstone',
          rows: (scope) => sql<boolean>`id = ${scope.institutionId}`,
        },
        // The platform's short reference lists, whole, so the IDs of a class, a place or a designation can be read.
        ...MASTER_TABLES.map((table) => ({ table, purge: 'keep' as const, rows: everyRow })),
        { table: 'institution_class_categories', purge: 'delete' },
        { table: 'role_assignments', purge: 'delete' },
        {
          table: 'files',
          purge: 'delete',
          // Earlier exports are not part of the Institution's data, and the proofs of its platform payments are BravyNix's.
          rows: (scope) =>
            sql<boolean>`institution_id = ${scope.institutionId} and purpose not in (13, 15)`,
          omit: ['storage_bucket', 'object_key'],
        },
        {
          table: 'audit_logs',
          // The school's entries go; BravyNix's own about the Society stay (`PURGE_KEPT_ENTITY_TYPES`).
          purge: 'trim',
          // As a school reads its audit log: not the platform's own records, nor the billing notes in the changes.
          rows: (scope) => sql<boolean>`institution_id = ${scope.institutionId}
            and (entity_type is null or entity_type not in (${sql.join(PLATFORM_ONLY_ENTITY_TYPES)}))`,
          omit: ['ip_address', 'user_agent'],
          clean: (row) => ({
            ...row,
            old_values: withoutPlatformOnly(row.entity_type as string | null, row.old_values),
            new_values: withoutPlatformOnly(row.entity_type as string | null, row.new_values),
          }),
        },
      ],
      {
        access_blocks: {
          purge: 'delete',
          reason: 'Super Admin controls on access, not the school’s data',
        },
        export_runs: { purge: 'delete', reason: 'The record of the exports themselves' },
        // Only the answers stored for the accounts that end with the Society are removed.
        idempotency_keys: {
          purge: 'trim',
          reason: 'Stored answers of retried requests, kept 24 hours',
        },
        inbox_items: {
          purge: 'delete',
          reason: 'Each person’s copies of notices, which the source records already hold',
        },
        // The purge's own job stays.
        jobs: { purge: 'delete', reason: 'The work queue of the worker' },
        number_sequences: {
          purge: 'delete',
          reason: 'Counters for receipt and admission numbers; the numbers are on their records',
        },
      },
    );
  }
}
