import { sqlRecorder } from '../../../test/support/sql-recorder.js';
import type { DatabaseService } from '../database/index.js';
import { GrantDirectory } from './grant-directory.js';
import type { SessionRepository } from './session.repository.js';

const build = (answers: readonly (readonly object[])[] = []) => {
  const { tx, queries } = sqlRecorder(answers);
  const directory = new GrantDirectory(
    { db: tx } as unknown as DatabaseService,
    {} as SessionRepository,
  );
  return { directory, queries };
};

describe('GrantDirectory.adminsOf', () => {
  it('reads the Society’s Owner grants and one Institution’s Admin grants, each person once', async () => {
    const { directory, queries } = build();
    expect(await directory.adminIdsOf('society-1', 'inst-1')).toEqual([]);
    const { sql, parameters } = queries[0]!;
    expect(sql).toMatch(
      /^select "user_id", "role_code", "staff_member_id" from "role_assignments"/,
    );
    expect(sql).toContain('"society_id" = $1 and "revoked_at" is null');
    expect(sql).toContain('("role_code" = $2 or ("role_code" = $3 and "institution_id" = $4))');
    expect(parameters).toEqual(['society-1', 2, 3, 'inst-1']);
  });

  it('reads the Admin grants of every Institution of the Society for no Institution', async () => {
    const { directory, queries } = build();
    await directory.adminIdsOf('society-1', null);
    expect(queries[0]!.sql).toContain('"role_code" in ($2, $3)');
    expect(queries[0]!.sql).not.toContain('institution_id');
    expect(queries[0]!.parameters).toEqual(['society-1', 2, 3]);
  });

  it('names each person once, as an Owner when they are also an Admin, with the record of the Admin grant', async () => {
    const { directory } = build([
      [
        { user_id: 'meera', role_code: 3, staff_member_id: 'staff-1' },
        { user_id: 'meera', role_code: 2, staff_member_id: null },
        { user_id: 'dev', role_code: 3, staff_member_id: 'staff-2' },
        { user_id: 'asha', role_code: 2, staff_member_id: null },
      ],
    ]);
    expect(await directory.adminsOf('society-1', 'inst-1')).toEqual([
      { userId: 'meera', roleCode: 2, staffMemberId: 'staff-1' },
      { userId: 'dev', roleCode: 3, staffMemberId: 'staff-2' },
      { userId: 'asha', roleCode: 2, staffMemberId: null },
    ]);
  });
});

const restore = async (closed: readonly string[]) => {
  const { directory } = build();
  const { tx, queries } = sqlRecorder();
  expect(await directory.restoreAccessInSociety(tx, 'society-1', 'why', closed)).toBe(0);
  return queries[0]!;
};

describe('GrantDirectory.restoreAccessInSociety', () => {
  it('clears the revocation of only the grants revoked for this reason in the Society', async () => {
    const { sql, parameters } = await restore([]);
    expect(sql).toBe(
      'update "role_assignments" set "revoked_at" = $1, "revoked_by" = $2, "revoke_reason" = $3 ' +
        'where "society_id" = $4 and "revoke_reason" = $5',
    );
    expect(parameters).toEqual([null, null, null, 'society-1', 'why']);
  });

  it('leaves the grants at the closed Institutions revoked, and still restores Owner grants', async () => {
    const { sql, parameters } = await restore(['inst-1']);
    expect(sql).toContain('("institution_id" is null or "institution_id" not in ($6))');
    expect(parameters.at(-1)).toBe('inst-1');
  });
});

describe('GrantDirectory.adminIdsOf', () => {
  it('is the people of adminsOf, as ids', async () => {
    const { directory } = build([
      [
        { user_id: 'meera', role_code: 3, staff_member_id: 'staff-1' },
        { user_id: 'meera', role_code: 3, staff_member_id: 'staff-1' },
        { user_id: 'asha', role_code: 2, staff_member_id: null },
      ],
    ]);
    expect(await directory.adminIdsOf('society-1', null)).toEqual(['meera', 'asha']);
  });
});

describe('GrantDirectory.ownerEmails', () => {
  it('reads the Owners of the Society, those whose grant ended only with its deactivation included', async () => {
    const { tx, queries } = sqlRecorder([[{ email: 'a@owner.test' }, { email: 'b@owner.test' }]]);
    const { directory } = build();
    expect(await directory.ownerEmails('society-1', 'why', tx)).toEqual([
      'a@owner.test',
      'b@owner.test',
    ]);
    const { sql, parameters } = queries[0]!;
    expect(sql).toMatch(/^select distinct "users"\."email" from "role_assignments" as "grant"/);
    expect(sql).toContain('("grant"."revoked_at" is null or "grant"."revoke_reason" = $3)');
    expect(parameters).toEqual([2, 'society-1', 'why']);
  });
});
