import { Injectable } from '@nestjs/common';
import type { Insertable, Selectable } from 'kysely';
import type { Tx } from '../../platform/database/index.js';
import type { PlatformDueProofsTable } from './billing.tables.js';

export type DueProofRow = Selectable<PlatformDueProofsTable>;

/** Queries on `platform_due_proofs`; every one runs in the caller's transaction, under row-level security. */
@Injectable()
export class DueProofRepository {
  find(tx: Tx, dueId: string): Promise<DueProofRow | undefined> {
    return tx
      .selectFrom('platform_due_proofs')
      .selectAll()
      .where('due_id', '=', dueId)
      .executeTakeFirst();
  }

  findByFile(tx: Tx, fileId: string): Promise<DueProofRow | undefined> {
    return tx
      .selectFrom('platform_due_proofs')
      .selectAll()
      .where('file_id', '=', fileId)
      .executeTakeFirst();
  }

  async insert(tx: Tx, values: Insertable<PlatformDueProofsTable>): Promise<void> {
    await tx.insertInto('platform_due_proofs').values(values).execute();
  }

  async show(tx: Tx, id: string, shown: boolean): Promise<void> {
    await tx
      .updateTable('platform_due_proofs')
      .set({ shown_to_school: shown })
      .where('id', '=', id)
      .execute();
  }

  async remove(tx: Tx, id: string): Promise<void> {
    await tx.deleteFrom('platform_due_proofs').where('id', '=', id).execute();
  }
}
