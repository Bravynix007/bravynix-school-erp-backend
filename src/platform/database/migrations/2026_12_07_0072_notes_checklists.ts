import { sql, type Kysely } from 'kysely';

/**
 * Personal notes and checklists (DDD 9.8 `personal_notes`, `checklists`, `checklist_items`; API design NOTE and CHK;
 * PRD 7.10). They belong to the person, not to a Society (M11), and follow the person across roles: row-level
 * security on the person is all a screen sees, so no Owner or Admin reads another person's. A person deletes their own
 * for good (D-05), and a checklist takes its items with it.
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    create table personal_notes (
      id uuid primary key,
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now(),
      user_id uuid not null references users (id) on delete cascade,
      title varchar(255),
      content text not null,
      is_pinned boolean not null default false,
      constraint ck_personal_notes_content check (char_length(content) between 1 and 10000 and btrim(content) <> '')
    )
  `.execute(db);
  await sql`
    create index ix_personal_notes_user on personal_notes (user_id, is_pinned desc, updated_at desc)
  `.execute(db);
  await sql`
    create table checklists (
      id uuid primary key,
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now(),
      user_id uuid not null references users (id) on delete cascade,
      title varchar(150) not null,
      constraint ck_checklists_title check (btrim(title) <> '')
    )
  `.execute(db);
  await sql`create index ix_checklists_user on checklists (user_id, updated_at desc)`.execute(db);
  await sql`
    create table checklist_items (
      id uuid primary key,
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now(),
      checklist_id uuid not null references checklists (id) on delete cascade,
      position smallint not null,
      item_text varchar(500) not null,
      is_done boolean not null default false,
      done_at timestamptz,
      constraint ck_checklist_items_text check (btrim(item_text) <> ''),
      constraint ck_checklist_items_done check (is_done = (done_at is not null))
    )
  `.execute(db);
  await sql`create index ix_checklist_items_checklist on checklist_items (checklist_id, position)`.execute(
    db,
  );

  for (const table of ['personal_notes', 'checklists', 'checklist_items']) {
    await sql.raw(`alter table ${table} enable row level security`).execute(db);
    await sql.raw(`alter table ${table} force row level security`).execute(db);
  }
  const mine = 'user_id = app_current_person_id()';
  // An item has no person of its own: it is the person's through its checklist.
  const itemMine = `exists (select 1 from checklists c where c.id = checklist_items.checklist_id and c.user_id = app_current_person_id())`;
  for (const [table, own] of [
    ['personal_notes', mine],
    ['checklists', mine],
    ['checklist_items', itemMine],
  ] as const) {
    for (const [command, clause] of [
      ['select', `using (${own})`],
      ['insert', `with check (${own})`],
      ['update', `using (${own}) with check (${own})`],
      ['delete', `using (${own})`],
    ] as const) {
      await sql
        .raw(`create policy ${table}_${command} on ${table} for ${command} ${clause}`)
        .execute(db);
    }
  }
  await sql`
    do $$
    begin
      if exists (select 1 from pg_roles where rolname = 'erp_app') then
        revoke all on table personal_notes, checklists, checklist_items from erp_app;
        grant select, insert, update, delete on table personal_notes, checklists, checklist_items to erp_app;
      end if;
    end;
    $$
  `.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  // Production migrations only add (SDD 16.6): people's own writing lives here.
  if (process.env.NODE_ENV === 'production') {
    throw new Error('Refusing to drop personal notes and checklists in production');
  }
  await sql`drop table if exists checklist_items`.execute(db);
  await sql`drop table if exists checklists`.execute(db);
  await sql`drop table if exists personal_notes`.execute(db);
}
