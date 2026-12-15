import { Injectable } from '@nestjs/common';
import { sql, type Insertable, type Selectable, type Updateable } from 'kysely';
import type { Tx } from '../database/index.js';
import type { FilesTable } from './files.tables.js';

export type FileRow = Selectable<FilesTable>;

/** The file's `delete_after` has come: the worker removes its object at its next sweep, so it is as good as gone. */
export function isDue(file: Pick<FileRow, 'delete_after'>, now: Date): boolean {
  return file.delete_after !== null && file.delete_after <= now;
}
export type NewFile = Insertable<FilesTable>;
export type FileChanges = Updateable<FilesTable>;

/** Queries on `files`; every one runs in the caller's transaction, under row-level security. */
@Injectable()
export class FilesRepository {
  find(tx: Tx, id: string): Promise<FileRow | undefined> {
    return tx.selectFrom('files').selectAll().where('id', '=', id).executeTakeFirst();
  }

  findByKey(tx: Tx, objectKey: string): Promise<FileRow | undefined> {
    return tx
      .selectFrom('files')
      .selectAll()
      .where('object_key', '=', objectKey)
      .executeTakeFirst();
  }

  findMany(tx: Tx, ids: readonly string[]): Promise<FileRow[]> {
    if (ids.length === 0) return Promise.resolve([]);
    return tx.selectFrom('files').selectAll().where('id', 'in', ids).execute();
  }

  /**
   * The object key of the logo of each Society or Institution among `ownerIds` that has one Ready and not due at `now`
   * (`app_logo_keys`, migration 0083, which reads past row-level security: logos are public).
   */
  async logoKeys(tx: Tx, ownerIds: readonly string[], now: Date): Promise<Map<string, string>> {
    if (ownerIds.length === 0) return new Map();
    const { rows } = await sql<{ owner_id: string; object_key: string }>`
      select owner_id, object_key from app_logo_keys(${[...ownerIds]}::uuid[], ${now})
    `.execute(tx);
    return new Map(rows.map((row) => [row.owner_id, row.object_key]));
  }

  insert(tx: Tx, values: NewFile): Promise<FileRow> {
    return tx.insertInto('files').values(values).returningAll().executeTakeFirstOrThrow();
  }

  /** Changes a file that is still Pending; undefined when someone else already settled it. */
  settlePending(tx: Tx, id: string, changes: FileChanges): Promise<FileRow | undefined> {
    return tx
      .updateTable('files')
      .set(changes)
      .where('id', '=', id)
      .where('file_status', '=', 1)
      .returningAll()
      .executeTakeFirst();
  }

  /** Changes a file whatever its status; the file must exist. */
  update(tx: Tx, id: string, changes: FileChanges): Promise<FileRow> {
    return tx
      .updateTable('files')
      .set(changes)
      .where('id', '=', id)
      .returningAll()
      .executeTakeFirstOrThrow();
  }
}
