import { body, problems } from '../../../test/support/dto-validation.js';
import { ChangeEmailDto, ChangeNameDto, NewPersonDto } from './account.dto.js';

describe('NewPersonDto', () => {
  it('takes an email alone, or with names', async () => {
    expect(await problems(body(NewPersonDto, { email: 'asha@example.com' }))).toEqual([]);
    expect(
      await problems(
        body(NewPersonDto, { email: 'asha@example.com', firstName: 'Asha', lastName: 'Rao' }),
      ),
    ).toEqual([]);
  });

  it.each([
    [{}, 'email'],
    [{ email: 'not-an-email' }, 'email'],
    [{ email: 'a@example.com', firstName: '' }, 'firstName'],
    [{ email: 'a@example.com', lastName: 'x'.repeat(101) }, 'lastName'],
    [{ email: 'a@example.com', role: 1 }, 'role'],
  ])('refuses %j', async (value, field) => {
    expect((await problems(body(NewPersonDto, value))).map((problem) => problem.field)).toContain(
      field,
    );
  });
});

describe('ChangeEmailDto', () => {
  it('needs the new email and the version', async () => {
    expect(await problems(body(ChangeEmailDto, { email: 'new@example.com', version: 2 }))).toEqual(
      [],
    );
    expect(await problems(body(ChangeEmailDto, { email: 'new@example.com' }))).not.toEqual([]);
    expect(await problems(body(ChangeEmailDto, { email: 'nope', version: 2 }))).not.toEqual([]);
  });
});

/** The fields `ChangeNameDto` refuses in `value`. */
const nameProblems = async (value: object) =>
  (await problems(body(ChangeNameDto, value))).map((problem) => problem.field);

describe('ChangeNameDto', () => {
  it('takes a first name with or without a last name', async () => {
    expect(await nameProblems({ firstName: 'Asha', lastName: 'Rao', version: 1 })).toEqual([]);
    expect(await nameProblems({ firstName: 'Asha', lastName: null, version: 1 })).toEqual([]);
    expect(await nameProblems({ firstName: 'Asha', version: 1 })).toEqual([]);
  });

  it.each([
    [{ version: 1 }, 'firstName'],
    [{ firstName: null, version: 1 }, 'firstName'],
    [{ firstName: '', version: 1 }, 'firstName'],
    [{ firstName: '   ', version: 1 }, 'firstName'],
    [{ firstName: 'x'.repeat(101), version: 1 }, 'firstName'],
    [{ firstName: 'Asha', lastName: '  ', version: 1 }, 'lastName'],
    [{ firstName: 'Asha', lastName: 'x'.repeat(101), version: 1 }, 'lastName'],
    [{ firstName: 'Asha' }, 'version'],
    [{ firstName: 'Asha', version: 1, email: 'a@example.com' }, 'email'],
  ])('refuses %j', async (value, field) => {
    expect(await nameProblems(value)).toContain(field);
  });
});
