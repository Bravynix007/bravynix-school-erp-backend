/**
 * The fields of an error that are kept in the log. A PostgreSQL error also carries `detail`, `where`, `hint` and
 * `internalQuery`, which can name the values involved (`Key (email)=(…) already exists`), so they are left out: a log
 * line never holds a person's data (API design 20.2, SDD 17.1). What is kept says which statement failed and why.
 */
const KEPT_FIELDS = [
  'code',
  'constraint',
  'table',
  'schema',
  'column',
  'dataType',
  'routine',
] as const;

/** How deep `cause` is followed. */
const MAX_CAUSES = 3;

/**
 * The `err` of a log line: the type, the message, the stack and the kept fields, and the same for each cause. pino-http
 * hands its error serializer the output of pino's standard one (`wrapErrorSerializer`): a plain object with `type` and
 * every field of the error copied, so both that and an `Error` itself are read here.
 */
export function serializeError(error: unknown, depth = 0): unknown {
  if (error === null || typeof error !== 'object') return error;
  const fields = error as Record<string, unknown>;
  const line: Record<string, unknown> = {
    type: error instanceof Error ? error.constructor.name : fields['type'],
    message: fields['message'],
    stack: fields['stack'],
  };
  for (const name of KEPT_FIELDS) {
    const value = fields[name];
    if (typeof value === 'string' || typeof value === 'number') line[name] = value;
  }
  const cause = fields['cause'];
  if (cause !== undefined && depth < MAX_CAUSES) line['cause'] = serializeError(cause, depth + 1);
  return line;
}
