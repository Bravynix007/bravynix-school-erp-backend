import { sql, type Kysely, type RawBuilder } from 'kysely';

/**
 * The parent read rules that listed the child's rows with `column in (select ...)` now look one row up with
 * `exists`, and only for a parent. The rules of a table are OR-ed, so staff queries carry the parent's rule too,
 * and the planner counted its whole sub-query again for every row it looked up. With two school years of enrolments
 * the student list then read the whole placement table once for each student, and timed out. Which rows a parent
 * reads is unchanged.
 */
const childIds = sql`any (app_current_child_ids())`;

/** Where the values that belong to the child come from: `select key from "from" where "where"`. */
interface Source {
  key: RawBuilder<unknown>;
  from: RawBuilder<unknown>;
  where: RawBuilder<unknown>;
}

/** How a rule asks whether a column of its row is one of a source's values. */
type Among = (column: string, source: Source) => RawBuilder<unknown>;

const lookUp: Among = (column, { key, from, where }) =>
  sql`exists (select 1 from ${from} where ${key} = ${sql.ref(column)} and ${where})`;

/** The form before this migration, which `down` puts back. */
const list: Among = (column, { key, from, where }) =>
  sql`${sql.ref(column)} in (select ${key} from ${from} where ${where})`;

const ofEnrolments = (key: string, from: RawBuilder<unknown>): Source => ({
  key: sql.ref(key),
  from,
  where: sql`e.student_id = ${childIds}`,
});
const enrolments = ofEnrolments('e.id', sql`student_enrolments e`);
const placements = (column: 'class_id' | 'section_id') =>
  ofEnrolments(
    `p.${column}`,
    sql`student_section_placements p join student_enrolments e on e.id = p.student_enrolment_id`,
  );
const feeAccounts = (column: 'id' | 'fee_structure_id') =>
  ofEnrolments(
    `a.${column}`,
    sql`student_fee_accounts a join student_enrolments e on e.id = a.student_enrolment_id`,
  );
const receiptPdfs = ofEnrolments(
  'r.receipt_pdf_file_id',
  sql`fee_receipts r
    join student_fee_accounts a on a.id = r.fee_account_id
    join student_enrolments e on e.id = a.student_enrolment_id`,
);
const publishedResults: Source = {
  key: sql`r.id`,
  from: sql`result_publications r`,
  where: sql`r.publication_status = 1`,
};
const photos: Source = {
  key: sql`s.photo_file_id`,
  from: sql`students s`,
  where: sql`s.id = ${childIds}`,
};
const documents: Source = {
  key: sql`d.file_id`,
  from: sql`documents d`,
  where: sql`d.status = 1 and d.student_id = ${childIds}`,
};

/** A rule's table, its name, and what a parent's row meets besides the role. */
type Rule = [table: string, policy: string, condition: RawBuilder<unknown>];

const childRule = (table: string, condition: RawBuilder<unknown>): Rule => [
  table,
  `${table}_select_child`,
  condition,
];

/** Every rule rewritten. */
const rules = (among: Among): Rule[] => {
  const byEnrolment = (table: string) =>
    childRule(table, among(`${table}.student_enrolment_id`, enrolments));
  const byFeeAccount = (table: string) =>
    childRule(table, among(`${table}.fee_account_id`, feeAccounts('id')));
  return [
    byEnrolment('student_section_placements'),
    byEnrolment('student_achievements'),
    byEnrolment('attendance_exceptions'),
    byEnrolment('student_fee_accounts'),
    byFeeAccount('student_fee_account_lines'),
    byFeeAccount('student_fee_instalments'),
    byFeeAccount('fee_receipts'),
    childRule('classes', among('classes.id', placements('class_id'))),
    childRule(
      'attendance_sessions',
      among('attendance_sessions.section_id', placements('section_id')),
    ),
    childRule(
      'result_publications',
      sql`publication_status = 1
        and ${among('result_publications.section_id', placements('section_id'))}`,
    ),
    childRule(
      'published_results',
      sql`${among('published_results.student_enrolment_id', enrolments)}
        and ${among('published_results.result_publication_id', publishedResults)}`,
    ),
    childRule('fee_structures', among('fee_structures.id', feeAccounts('fee_structure_id'))),
    childRule(
      'fee_structure_categories',
      among('fee_structure_categories.fee_structure_id', feeAccounts('fee_structure_id')),
    ),
    childRule(
      'files',
      sql`((purpose = 3 and ${among('files.id', photos)})
        or (purpose = 5 and ${among('files.id', documents)}))`,
    ),
    ['files', 'files_select_receipt_child', sql`purpose = 8 and ${among('files.id', receiptPdfs)}`],
  ];
};

async function rewrite(db: Kysely<unknown>, among: Among): Promise<void> {
  // Changing a rule locks its table for a moment; give up rather than queue behind a long write.
  await sql`set local lock_timeout = '5s'`.execute(db);
  for (const [table, policy, condition] of rules(among)) {
    await sql`
      alter policy ${sql.id(policy)} on ${sql.table(table)}
      using (app_current_role_code() = 5 and ${condition})
    `.execute(db);
  }
}

export async function up(db: Kysely<unknown>): Promise<void> {
  await rewrite(db, lookUp);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  // Production migrations only add (SDD 16.6).
  if (process.env.NODE_ENV === 'production') {
    throw new Error('Refusing to drop the faster parent read rules in production');
  }
  await rewrite(db, list);
}
