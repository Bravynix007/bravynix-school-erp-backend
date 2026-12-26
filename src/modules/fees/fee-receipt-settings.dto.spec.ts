import { body, problems } from '../../../test/support/dto-validation.js';
import { FeeReceiptChoicesDto, UpdateFeeReceiptSettingsDto } from './fee-receipt-settings.dto.js';

const choices = {
  showLogo: true,
  showAddress: true,
  address: '12 Temple Road, Bengaluru 560041',
  showPhone: true,
  phone: '+91 00000 00000',
};

const refused = (value: object) =>
  problems(body(UpdateFeeReceiptSettingsDto, { version: 1, ...choices, ...value }));

describe('UpdateFeeReceiptSettingsDto', () => {
  it('takes a first save, and null for what follows the profile', async () => {
    expect(await refused({ version: 0, address: null, phone: null })).toEqual([]);
  });

  it('takes an address in an Indian script', async () => {
    expect(await refused({ address: 'ಜಯನಗರ, ಬೆಂಗಳೂರು' })).toEqual([]);
  });

  it.each(['version', 'showLogo', 'showAddress', 'showPhone', 'address', 'phone'])(
    'refuses a save without %s',
    async (field) => {
      expect(await refused({ [field]: undefined })).toContainEqual({
        field,
        code: expect.any(String) as string,
      });
    },
  );

  it.each([
    [{ version: -1 }, 'version'],
    [{ version: '1' }, 'version'],
    [{ showLogo: 'true' }, 'showLogo'],
    [{ showAddress: null }, 'showAddress'],
    [{ showPhone: 1 }, 'showPhone'],
    [{ address: '' }, 'address'],
    [{ address: '   ' }, 'address'],
    [{ address: 'a'.repeat(301) }, 'address'],
    [{ address: 'Temple Road 🏫' }, 'address'],
    [{ phone: '' }, 'phone'],
    [{ phone: 'call us' }, 'phone'],
    [{ phone: '1'.repeat(21) }, 'phone'],
  ])('refuses %o', async (value, field) => {
    expect((await refused(value)).map((problem) => problem.field)).toEqual([field]);
  });
});

describe('FeeReceiptChoicesDto', () => {
  it('is what a preview takes: the choice, with no version', async () => {
    expect(await problems(body(FeeReceiptChoicesDto, choices))).toEqual([]);
    expect(await problems(body(FeeReceiptChoicesDto, { ...choices, version: 1 }))).toEqual([
      { field: 'version', code: expect.any(String) as string },
    ]);
  });
});
