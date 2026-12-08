import { sql, type Kysely } from 'kysely';

/**
 * A notice may open a thirteenth screen: "Institution fees" (DDD 9.8). The weekly "Fees overdue" list is about an
 * Institution, not one account, so its target is the Institution and the app opens its Manage Fees screen. The check
 * on `inbox_items.target_type` allowed 1 to 12; it now allows 1 to 13. On the partitioned table the constraint is
 * dropped and added once, and every partition follows.
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`alter table inbox_items drop constraint ck_inbox_items_target_type`.execute(db);
  await sql`
    alter table inbox_items add constraint ck_inbox_items_target_type
      check (target_type is null or target_type between 1 and 13)
  `.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  // Production migrations only add (SDD 16.6): rows may already carry the new type.
  if (process.env.NODE_ENV === 'production') {
    throw new Error('Refusing to drop the Institution fees target of inbox_items in production');
  }
  await sql`delete from inbox_items where target_type = 13`.execute(db);
  await sql`alter table inbox_items drop constraint ck_inbox_items_target_type`.execute(db);
  await sql`
    alter table inbox_items add constraint ck_inbox_items_target_type
      check (target_type is null or target_type between 1 and 12)
  `.execute(db);
}
