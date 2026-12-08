import { Injectable } from '@nestjs/common';
import type { Insertable, Selectable } from 'kysely';
import type { Tx } from '../../platform/database/index.js';
import type { AnnouncementsTable } from './announcements.tables.js';

export type AnnouncementRow = Selectable<AnnouncementsTable>;
export type NewAnnouncement = Insertable<AnnouncementsTable>;

/** The `announcements` table, read and written in the caller's transaction, under row-level security. */
@Injectable()
export class AnnouncementRepository {
  /** An announcement is written once. The insert reads nothing back: the caller has what it wrote. */
  async insert(tx: Tx, row: NewAnnouncement): Promise<void> {
    await tx.insertInto('announcements').values(row).execute();
  }
}
