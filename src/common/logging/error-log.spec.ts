import { serializeError } from './error-log.js';

/** The shape `pg` gives a unique violation. */
function uniqueViolation(): Error {
  return Object.assign(
    new Error('duplicate key value violates unique constraint "uq_users_email"'),
    {
      code: '23505',
      constraint: 'uq_users_email',
      table: 'users',
      schema: 'public',
      detail: 'Key (email_lower)=(asha.rao@example.in) already exists.',
      where: 'SQL statement "insert into users values (\'asha.rao@example.in\')"',
      hint: 'asha.rao@example.in',
      internalQuery: "select 'asha.rao@example.in'",
      parameters: ['asha.rao@example.in'],
    },
  );
}

describe('serializeError (API design 20.2)', () => {
  it('keeps what failed and drops every field that can name a value', () => {
    const line = serializeError(uniqueViolation()) as Record<string, unknown>;
    expect(line).toEqual({
      type: 'Error',
      message: 'duplicate key value violates unique constraint "uq_users_email"',
      stack: expect.stringContaining('duplicate key value'),
      code: '23505',
      constraint: 'uq_users_email',
      table: 'users',
      schema: 'public',
    });
    expect(JSON.stringify(line)).not.toContain('asha.rao');
  });

  it('serializes the cause the same way, dropping its values', () => {
    const line = serializeError(new Error('x', { cause: uniqueViolation() })) as Record<
      string,
      unknown
    >;
    expect(line['cause']).toEqual({
      type: 'Error',
      message: 'duplicate key value violates unique constraint "uq_users_email"',
      stack: expect.stringContaining('duplicate key value'),
      code: '23505',
      constraint: 'uq_users_email',
      table: 'users',
      schema: 'public',
    });
  });

  it('follows the cause three deep and drops a fourth', () => {
    const fourth = new Error('fourth', { cause: uniqueViolation() });
    const outer = new Error('outer', {
      cause: new Error('first', {
        cause: new Error('second', { cause: new Error('third', { cause: fourth }) }),
      }),
    });
    const line = serializeError(outer) as Record<string, unknown>;
    const first = line['cause'] as Record<string, unknown>;
    const second = first['cause'] as Record<string, unknown>;
    const third = second['cause'] as Record<string, unknown>;
    expect([first['message'], second['message'], third['message']]).toEqual([
      'first',
      'second',
      'third',
    ]);
    expect(Object.keys(third)).not.toContain('cause');
  });

  it('reads the plain object pino-http hands over after its standard serializer', () => {
    const standard = {
      ...uniqueViolation(),
      type: 'DatabaseError',
      message: 'duplicate key',
      stack: 'at x',
    };
    const line = serializeError(standard);
    expect(line).toEqual({
      type: 'DatabaseError',
      message: 'duplicate key',
      stack: 'at x',
      code: '23505',
      constraint: 'uq_users_email',
      table: 'users',
      schema: 'public',
    });
  });

  it('keeps the class name of a custom error', () => {
    class EmailTimeout extends Error {}
    expect(serializeError(new EmailTimeout('late'))).toMatchObject({ type: 'EmailTimeout' });
  });

  it('passes anything that is not an error through', () => {
    expect(serializeError('text')).toBe('text');
    expect(serializeError(undefined)).toBeUndefined();
  });
});
