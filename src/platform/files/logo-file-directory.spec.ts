import { FixedClock } from '../../common/time/clock.js';
import type { Tx } from '../database/index.js';
import type { FileDirectory } from './file-directory.js';
import { FilePurpose } from './file-purposes.js';
import type { FilesRepository } from './files.repository.js';
import { LogoFileDirectory } from './logo-file-directory.js';
import type { ObjectStorage } from './object-storage.js';

const tx = {} as Tx;
const clock = new FixedClock('2026-12-15T04:30:00.000Z');

function build() {
  const requireReady = vi.fn<FileDirectory['requireReady']>().mockResolvedValue();
  const logoKeys = vi
    .fn<FilesRepository['logoKeys']>()
    .mockResolvedValue(new Map([['inst-1', 'public/s/inst-1/2/k']]));
  const publicUrl = vi
    .fn<ObjectStorage['publicUrl']>()
    .mockImplementation((key) => `https://cdn.test/${key}`);
  const logos = new LogoFileDirectory(
    { requireReady } as unknown as FileDirectory,
    { logoKeys } as unknown as FilesRepository,
    { publicUrl } as unknown as ObjectStorage,
    clock,
  );
  return { logos, requireReady, logoKeys };
}

describe('LogoFileDirectory', () => {
  it('takes a Society logo (purpose 1) of the Society, with no Institution', async () => {
    const t = build();
    await t.logos.requireLogo(tx, 'f1', { societyId: 's1', institutionId: null }, 'logoFileId');
    expect(t.requireReady).toHaveBeenCalledWith(
      tx,
      'f1',
      { purpose: FilePurpose.SocietyLogo, institutionId: null, societyId: 's1' },
      'logoFileId',
    );
  });

  it('takes an Institution logo (purpose 2) of that Institution and Society', async () => {
    const t = build();
    await t.logos.requireLogo(tx, 'f1', { societyId: 's1', institutionId: 'i1' }, 'logoFileId');
    expect(t.requireReady).toHaveBeenCalledWith(
      tx,
      'f1',
      { purpose: FilePurpose.InstitutionLogo, institutionId: 'i1', societyId: 's1' },
      'logoFileId',
    );
  });

  it('answers the public address of each logo, as of the clock', async () => {
    const t = build();
    expect(await t.logos.logoUrls(tx, ['inst-1', 'inst-2'])).toEqual(
      new Map([['inst-1', 'https://cdn.test/public/s/inst-1/2/k']]),
    );
    expect(t.logoKeys).toHaveBeenCalledWith(tx, ['inst-1', 'inst-2'], clock.now());
  });
});
