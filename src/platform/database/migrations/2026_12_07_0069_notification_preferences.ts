import { sql, type Kysely } from 'kysely';

/**
 * Notification settings (DDD 9.8 `notification_preferences`; API design ME-05, ME-06; PRD 10): the categories a person
 * switched off. A missing row means on, so nothing is written until a person changes something. The table belongs to
 * the person, not to a Society (as the inbox does), so a row-level policy on the person is all a screen sees.
 *
 * The worker that sends a push is no person and may not read anyone's settings, so `maintenance.push_muted_users`
 * answers only which of the given people switched this category's push off. It is a function the app role may only
 * call (as `maintenance.deliver_inbox_items` is) and it gives no other column.
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    create table notification_preferences (
      user_id uuid not null references users (id) on delete cascade,
      category smallint not null,
      push_enabled boolean not null,
      updated_at timestamptz not null default now(),
      primary key (user_id, category),
      constraint ck_notification_preferences_category check (category between 1 and 10)
    )
  `.execute(db);
  await sql`alter table notification_preferences enable row level security`.execute(db);
  await sql`alter table notification_preferences force row level security`.execute(db);
  for (const [command, clause] of [
    ['select', 'using (user_id = app_current_person_id())'],
    ['insert', 'with check (user_id = app_current_person_id())'],
    [
      'update',
      'using (user_id = app_current_person_id()) with check (user_id = app_current_person_id())',
    ],
    ['delete', 'using (user_id = app_current_person_id())'],
  ] as const) {
    await sql
      .raw(
        `create policy notification_preferences_${command} on notification_preferences for ${command} ${clause}`,
      )
      .execute(db);
  }

  // The function below runs as the owner role, which forced row-level security still binds: it gets the one narrow
  // read policy it needs, as the inbox fan-out does (`inbox_items_deliverer_select`).
  await sql`
    do $$
    begin
      execute format(
        'create policy notification_preferences_muted_select on public.notification_preferences for select to %I using (true)',
        current_user
      );
    end;
    $$
  `.execute(db);
  await sql`
    create function maintenance.push_muted_users(p_category smallint, p_users uuid[])
    returns table (user_id uuid)
    language sql
    stable
    security definer
    set search_path = pg_catalog, pg_temp
    as $$
      select p.user_id from public.notification_preferences p
      where p.category = p_category and not p.push_enabled and p.user_id = any (p_users)
    $$
  `.execute(db);
  await sql`revoke all on function maintenance.push_muted_users(smallint, uuid[]) from public`.execute(
    db,
  );
  await sql`
    do $$
    begin
      if exists (select 1 from pg_roles where rolname = 'erp_app') then
        grant execute on function maintenance.push_muted_users(smallint, uuid[]) to erp_app;
      end if;
    end;
    $$
  `.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  // Production migrations only add (SDD 16.6): people's settings live here.
  if (process.env.NODE_ENV === 'production') {
    throw new Error('Refusing to drop notification_preferences in production: it holds settings');
  }
  await sql`drop function if exists maintenance.push_muted_users(smallint, uuid[])`.execute(db);
  await sql`drop table if exists notification_preferences`.execute(db);
}
