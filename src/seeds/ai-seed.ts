import { sql, type Kysely } from 'kysely';
import { clearScope, scopeTo } from './academic-seed.js';
import { seededStudentId } from './people-seed.js';
import { institutions, personaByKey } from './two-worlds.js';

const seedId = (n: number): string => `00000000-0000-7000-8000-${n.toString().padStart(12, '0')}`;

/** The parent who asks, and the child it is about, in the Institutions that have a chat. */
const CHATS = [
  { institution: 'A1', parent: 'P-A1-one', child: 'C-A1-one' },
  { institution: 'B1', parent: 'P-B1', child: 'C-B1-one' },
] as const;

/**
 * The AI assistant's rows in both worlds (DDD 9.11): usage for every Institution (today, India time), a switch row for
 * A1 and B1 (A2 has none, so it runs on the defaults), and in A1 and B1 one chat of a parent about a child, the
 * usage of that call and a report of its answer. A test can then show each is read only by those who may. The chat is
 * today's, so it lives in today's partition (made by the migration and kept ahead by the worker). Safe to run twice.
 */
export async function writeAiSeed(db: Kysely<unknown>): Promise<void> {
  if (db.isTransaction) return writeIn(db);
  await db.transaction().execute(writeIn);
}

async function writeIn(tx: Kysely<unknown>): Promise<void> {
  for (const institution of institutions) {
    const societyId = await scopeTo(tx, institution.id, `AI usage of ${institution.key}`);
    await sql`
      insert into ai_usage_daily
        (usage_date, institution_id, society_id, question_count, input_tokens, output_tokens, estimated_cost_inr)
      values ((now() at time zone 'Asia/Kolkata')::date, ${institution.id}, ${societyId}, 3, 1800, 240, 0.0042)
      on conflict (usage_date, institution_id) do nothing
    `.execute(tx);
    if (institution.key === 'A2') continue;
    // Super Admin writes the switch and the cap (it is the platform's setting, PRD decision 39).
    await sql`
      insert into ai_institution_settings
        (institution_id, society_id, created_by, ai_enabled, monthly_question_cap)
      values (${institution.id}, ${societyId}, ${personaByKey('SA1').id},
        ${institution.key === 'A1'}, ${institution.key === 'A1' ? 500 : null})
      on conflict (institution_id) do nothing
    `.execute(tx);
  }

  for (const [index, chat] of CHATS.entries()) {
    const home = institutions.find((entry) => entry.key === chat.institution)!;
    const societyId = await scopeTo(tx, home.id, `AI chat of ${chat.child}`);
    const parentId = personaByKey(chat.parent).id;
    const studentId = seededStudentId(chat.child);
    const base = 9501 + index * 10;
    await sql`select set_config('app.person_id', ${parentId}, true)`.execute(tx);
    // The usage log is Super Admin's to read, so it is written before the seed acts as the parent.
    await sql`
      insert into ai_usage_events
        (id, created_at, society_id, institution_id, student_id, user_id, model, prompt_version, input_tokens,
         output_tokens, estimated_cost_inr, call_outcome)
      values (${seedId(base + 2)}, date_trunc('day', now() at time zone 'Asia/Kolkata') at time zone 'Asia/Kolkata',
        ${societyId}, ${home.id}, ${studentId}, ${parentId}, 'gemini-3.5-flash-lite', 1, 600,
        80, 0.0014, 1)
      on conflict (id, created_at) do nothing
    `.execute(tx);
    // As the parent's own request runs: the person and the child, with the Society the server adds for the usage row.
    await sql`select set_config('app.role_code', '5', true)`.execute(tx);
    await sql`select set_config('app.child_ids', ${studentId}, true)`.execute(tx);
    await sql`
      insert into ai_chat_messages
        (id, chat_date, society_id, institution_id, student_id, user_id, sender, content, input_tokens, output_tokens)
      values
        (${seedId(base)}, (now() at time zone 'Asia/Kolkata')::date, ${societyId}, ${home.id}, ${studentId},
          ${parentId}, 1, 'How is my attendance this month?', null, null),
        (${seedId(base + 1)}, (now() at time zone 'Asia/Kolkata')::date, ${societyId}, ${home.id}, ${studentId},
          ${parentId}, 2, 'Your attendance this month is 92 percent.', 600, 80)
      on conflict (id, chat_date) do nothing
    `.execute(tx);
    await sql`
      insert into ai_reports
        (id, created_by, society_id, institution_id, student_id, reporter_user_id, reported_message_id,
         reported_answer, chat_copy, reason, comment)
      values (${seedId(base + 3)}, ${parentId}, ${societyId}, ${home.id}, ${studentId}, ${parentId},
        ${seedId(base + 1)}, 'Your attendance this month is 92 percent.',
        ${JSON.stringify([
          { sender: 1, content: 'How is my attendance this month?' },
          { sender: 2, content: 'Your attendance this month is 92 percent.' },
        ])}::jsonb, 1, 'It was 90 percent.')
      on conflict (id) do nothing
    `.execute(tx);
    await sql`select set_config('app.person_id', '', true)`.execute(tx);
    await sql`select set_config('app.child_ids', '', true)`.execute(tx);
  }
  await clearScope(tx);
}
