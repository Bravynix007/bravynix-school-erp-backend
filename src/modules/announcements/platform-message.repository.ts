import { Injectable } from '@nestjs/common';
import type { Insertable, Selectable } from 'kysely';
import type { Tx } from '../../platform/database/index.js';
import type { PlatformMessagesTable } from './announcements.tables.js';

export type PlatformMessageRow = Selectable<PlatformMessagesTable>;

/** Queries on `platform_messages`; every one runs in the caller's transaction, under row-level security. */
@Injectable()
export class PlatformMessageRepository {
  async insert(tx: Tx, values: Insertable<PlatformMessagesTable>): Promise<void> {
    await tx.insertInto('platform_messages').values(values).execute();
  }

  async find(tx: Tx, id: string): Promise<PlatformMessageRow | undefined> {
    return tx.selectFrom('platform_messages').selectAll().where('id', '=', id).executeTakeFirst();
  }

  /** A page, newest first, and how many messages there are. */
  async page(
    tx: Tx,
    limit: number,
    offset: number,
  ): Promise<{ rows: PlatformMessageRow[]; total: number }> {
    const rows = await tx
      .selectFrom('platform_messages')
      .selectAll()
      .orderBy('created_at', 'desc')
      .orderBy('id', 'desc')
      .limit(limit)
      .offset(offset)
      .execute();
    const { total } = await tx
      .selectFrom('platform_messages')
      .select((eb) => eb.fn.countAll<number>().as('total'))
      .executeTakeFirstOrThrow();
    return { rows, total: Number(total) };
  }
}
