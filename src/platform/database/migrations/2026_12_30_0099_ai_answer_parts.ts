import { sql, type Kysely } from 'kysely';

/**
 * A learning answer of the assistant comes in parts that the app draws: an example, a picture, a formula, steps and a
 * question to try (API design 10.24, PRD 7.15). `content` keeps the same words as plain text, for older apps and for a
 * reported answer's copy. The column goes with the day's partition like the rest of the row.
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    alter table ai_chat_messages
      add column parts jsonb,
      add constraint ck_ai_chat_messages_parts check (
        parts is null or (sender = 2 and jsonb_typeof(parts) = 'array')
      )
  `.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  if (process.env.NODE_ENV === 'production') {
    throw new Error('Refusing to drop the parts of the assistant’s answers in production');
  }
  await sql`alter table ai_chat_messages drop column parts`.execute(db);
}
