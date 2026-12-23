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

  it('follows the cause the same way, three deep at most', () => {
    const outer = new Error('outer', {
      cause: new Error('middle', { cause: new Error('inner', { cause: uniqueViolation() }) }),
    });
    const line = serializeError(outer) as Record<string, unknown>;
    expect(JSON.stringify(line)).not.toContain('asha.rao');
    const third = ((line['cause'] as Record<string, unknown>)['cause'] as Record<string, unknown>)[
      'cause'
    ] as Record<string, unknown>;
    expect(third['message']).toBe(
      'duplicate key value violates unique constraint "uq_users_email"',
    );
    expect(third['cause']).toBeUndefined();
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
