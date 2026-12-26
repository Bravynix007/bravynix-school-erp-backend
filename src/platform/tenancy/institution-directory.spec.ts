import type { Tx } from '../database/index.js';
import type { MasterReferences } from '../masters/index.js';
import { InstitutionDirectory } from './institution-directory.js';
import type { InstitutionRepository } from './institution.repository.js';
import type { SocietyRepository } from './society.repository.js';

type Ref =
  Awaited<ReturnType<InstitutionRepository['refs']>> extends Map<string, infer R> ? R : never;

const institution = (id: string, status = 1, society = 'society-1'): [string, Ref] => [
  id,
  { id, name: id, society_id: society, status },
];

function build(institutions: [string, Ref][], societyStatus = 1) {
  const refs = vi.fn<InstitutionRepository['refs']>().mockResolvedValue(new Map(institutions));
  const societyRefs = vi
    .fn<SocietyRepository['refs']>()
    .mockResolvedValue(
      new Map([
        ['society-1', { id: 'society-1', code: 'SUN', name: 'Sunrise', status: societyStatus }],
      ]),
    );
  const directory = new InstitutionDirectory(
    { refs } as unknown as InstitutionRepository,
    { refs: societyRefs } as unknown as SocietyRepository,
    {} as MasterReferences,
  );
  return { directory, refs, societyRefs };
}

const tx = {} as Tx;
const items = [
  { id: 'a', field: 'institutionIds[0]' },
  { id: 'b', field: 'institutionIds[1]' },
];

describe('InstitutionDirectory.requireActive', () => {
  it('reads every Institution and every Society once, and lets active ones through', async () => {
    const t = build([institution('a'), institution('b')]);
    await expect(t.directory.requireActive(tx, items)).resolves.toBeUndefined();
    expect(t.refs).toHaveBeenCalledWith(tx, ['a', 'b']);
    expect(t.societyRefs).toHaveBeenCalledTimes(1);
    expect(t.societyRefs).toHaveBeenCalledWith(tx, ['society-1']);
  });

  it('is 404 for an Institution the caller cannot see', async () => {
    const t = build([institution('a')]);
    await expect(t.directory.requireActive(tx, items)).rejects.toMatchObject({ status: 404 });
  });

  it('is 422 on the field of the first Institution that is deactivated', async () => {
    const t = build([institution('a', 0), institution('b', 0)]);
    await expect(t.directory.requireActive(tx, items)).rejects.toMatchObject({
      status: 422,
      code: 'REFERENCE_INACTIVE',
      options: { errors: [{ field: 'institutionIds[0]', code: 'REFERENCE_INACTIVE' }] },
    });
  });

  it('is 422 when the Society of an active Institution is deactivated', async () => {
    const t = build([institution('a'), institution('b')], 0);
    await expect(t.directory.requireActive(tx, items)).rejects.toMatchObject({
      status: 422,
      code: 'REFERENCE_INACTIVE',
    });
  });
});

describe('InstitutionDirectory.inactive', () => {
  it('names the deactivated Institutions among those asked, in one read', async () => {
    const t = build([institution('a'), institution('b', 0), institution('c', 0)]);
    await expect(t.directory.inactive(tx, ['a', 'b', 'c', 'gone'])).resolves.toEqual(['b', 'c']);
    expect(t.refs).toHaveBeenCalledTimes(1);
  });
});

const buildFind = (row: object | undefined, societyStatus = 1) => {
  const find = vi.fn<InstitutionRepository['find']>().mockResolvedValue(row as never);
  const societyFind = vi
    .fn<SocietyRepository['find']>()
    .mockResolvedValue({ id: 'society-1', status: societyStatus } as never);
  return new InstitutionDirectory(
    { find } as unknown as InstitutionRepository,
    { find: societyFind } as unknown as SocietyRepository,
    { cityName: () => Promise.resolve('Bengaluru') } as unknown as MasterReferences,
  );
};

describe('InstitutionDirectory.find', () => {
  const row = { id: 'a', society_id: 'society-1', name: 'Green Valley', code: 'GVS', status: 1 };

  it('answers the Institution with its name and the code its numbers start with', async () => {
    expect(await buildFind(row).find(tx, 'a')).toEqual({
      id: 'a',
      societyId: 'society-1',
      name: 'Green Valley',
      code: 'GVS',
      active: true,
    });
  });

  it('is not active when the Institution or its Society is deactivated, and undefined when it cannot be seen', async () => {
    expect((await buildFind({ ...row, status: 0 }).find(tx, 'a'))!.active).toBe(false);
    expect((await buildFind(row, 0).find(tx, 'a'))!.active).toBe(false);
    expect(await buildFind(undefined).find(tx, 'a')).toBeUndefined();
  });
});

describe('InstitutionDirectory.letterhead', () => {
  const profile = {
    logo_file_id: 'logo-1',
    address_line_1: '12 Temple Road',
    address_line_2: null,
    city_id: 'city-1',
    pincode: '560041',
    country_code: '91',
    phone_number: '9000000000',
    telephone: null,
  };

  it('gives the logo, and the address and phone number as a page prints them', async () => {
    expect(await buildFind(profile).letterhead(tx, 'a')).toEqual({
      logoFileId: 'logo-1',
      address: '12 Temple Road, Bengaluru 560041',
      phone: '+91 90000 00000',
    });
  });

  it('names no city for a profile without one, and is undefined when it cannot be seen', async () => {
    const found = await buildFind({ ...profile, city_id: null }).letterhead(tx, 'a');
    expect(found!.address).toBe('12 Temple Road, 560041');
    expect(await buildFind(undefined).letterhead(tx, 'a')).toBeUndefined();
  });
});
