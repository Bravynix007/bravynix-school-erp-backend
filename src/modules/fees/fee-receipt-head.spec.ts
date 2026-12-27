import type { Tx } from '../../platform/database/index.js';
import type { InstitutionDirectory, Letterhead } from '../../platform/tenancy/index.js';
import { FeeReceiptHead, headOf, NOTHING_CHOSEN, type ReceiptChoices } from './fee-receipt-head.js';
import type {
  FeeReceiptSettingsRepository,
  FeeReceiptSettingsRow,
} from './fee-receipt-settings.repository.js';

const profile: Letterhead = {
  logoFileId: 'logo-1',
  address: '12 Temple Road, Bengaluru 560041',
  phone: '+91 90000 00000',
};

const everything: ReceiptChoices = {
  showLogo: true,
  showAddress: true,
  address: null,
  showPhone: true,
  phone: null,
};

describe('headOf', () => {
  it('prints nothing until the school chooses', () => {
    expect(headOf(NOTHING_CHOSEN, profile)).toEqual({ logoFileId: null, lines: {} });
  });

  it('follows the profile for what the school switched on and did not type', () => {
    expect(headOf(everything, profile)).toEqual({
      logoFileId: 'logo-1',
      lines: { address: profile.address, phone: profile.phone },
    });
  });

  it('prints the address and the number the school typed instead of the profile’s', () => {
    const typed = { ...everything, address: 'Opposite the lake', phone: '080 0000 0000' };
    expect(headOf(typed, profile).lines).toEqual({
      address: 'Opposite the lake',
      phone: '080 0000 0000',
    });
  });

  it.each([
    ['3rd Cross\nJayanagar\r\nBengaluru', '3rd Cross, Jayanagar, Bengaluru'],
    ['3rd Cross,\n\n  Jayanagar , \n', '3rd Cross, Jayanagar'],
    ['Jayanagar\n, Bengaluru\n ,, 560041', 'Jayanagar, Bengaluru, 560041'],
    [', Temple Road', 'Temple Road'],
    ['12, Temple Road', '12, Temple Road'],
  ])('prints %j on one line with its commas', (address, printed) => {
    expect(headOf({ ...everything, address }, profile).lines.address).toBe(printed);
  });

  it('leaves out an address of commas and line breaks alone', () => {
    expect(headOf({ ...everything, address: ',\n,' }, profile).lines).toEqual({
      phone: profile.phone,
    });
  });

  it('keeps what was typed to itself while its switch is off', () => {
    const off = { ...NOTHING_CHOSEN, address: 'Opposite the lake', phone: '080 0000 0000' };
    expect(headOf(off, profile)).toEqual({ logoFileId: null, lines: {} });
  });

  it('leaves out a line the profile has nothing for', () => {
    const bare = { logoFileId: null, address: null, phone: null };
    expect(headOf(everything, bare)).toEqual({ logoFileId: null, lines: {} });
  });
});

const tx = {} as Tx;

function build(row: Partial<FeeReceiptSettingsRow> | undefined, found: Letterhead | undefined) {
  const letterhead = vi.fn<InstitutionDirectory['letterhead']>().mockResolvedValue(found);
  const head = new FeeReceiptHead(
    {
      find: vi.fn<FeeReceiptSettingsRepository['find']>().mockResolvedValue(row as never),
    } as unknown as FeeReceiptSettingsRepository,
    { letterhead } as unknown as InstitutionDirectory,
  );
  return { head, letterhead };
}

describe('FeeReceiptHead.of', () => {
  const row = {
    show_logo: true,
    show_address: false,
    address: null,
    show_phone: true,
    phone: '080 0000 0000',
  };

  it('gives the head of the saved choice with the profile as it is now', async () => {
    expect(await build(row, profile).head.of(tx, 'inst')).toEqual({
      logoFileId: 'logo-1',
      lines: { phone: '080 0000 0000' },
    });
  });

  it('reads no profile for a school that has saved no choice', async () => {
    const t = build(undefined, profile);
    expect(await t.head.of(tx, 'inst')).toEqual({ logoFileId: null, lines: {} });
    expect(t.letterhead).not.toHaveBeenCalled();
  });

  it('is 404 when the Institution cannot be seen', async () => {
    await expect(build(row, undefined).head.of(tx, 'inst')).rejects.toMatchObject({ status: 404 });
  });
});
