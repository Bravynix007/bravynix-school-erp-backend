import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import type { AppConfig } from '../../config/app-config.js';
import type { Tx } from '../../platform/database/index.js';
import { UpdateReceiptContactsDto } from './receipt-contacts.dto.js';
import { ReceiptContacts, type ReceiptContactsRow } from './receipt-contacts.js';

const contacts = new ReceiptContacts({
  env: {
    RECEIPT_ISSUER_EMAIL: 'support@bravynix.com',
    RECEIPT_ISSUER_PHONE: '00000 00000',
  },
} as unknown as AppConfig);

const configured = { email: 'support@bravynix.com', phone: '00000 00000', address: null };

const saved = (fields: Partial<ReceiptContactsRow>) =>
  ({ email: null, phone: null, address: null, ...fields }) as ReceiptContactsRow;

const txWith = (row: ReceiptContactsRow) =>
  ({
    selectFrom: () => ({
      selectAll: () => ({ executeTakeFirstOrThrow: () => Promise.resolve(row) }),
    }),
  }) as unknown as Tx;

describe('the contact details of a receipt', () => {
  it('are the configured ones until Super Admin saves, then exactly what was saved', () => {
    expect(contacts.inForce(saved({}))).toEqual(configured);
    // A phone or an address left out stays out: nothing configured comes back in its place.
    expect(contacts.inForce(saved({ email: 'a@bravynix.test' }))).toEqual({
      email: 'a@bravynix.test',
      phone: null,
      address: null,
    });
  });

  it('are kept on a due as they are in force, and printed from what it kept', async () => {
    const kept = await contacts.toKeep(txWith(saved({})));
    expect(kept).toEqual({
      receipt_email: 'support@bravynix.com',
      receipt_phone: '00000 00000',
      receipt_address: null,
    });
    expect(
      contacts.printedFor({ ...kept, receipt_email: 'old@bravynix.test', receipt_phone: null }),
    ).toEqual({ email: 'old@bravynix.test', phone: null, address: null });
    expect(
      contacts.printedFor({ receipt_email: null, receipt_phone: null, receipt_address: null }),
    ).toEqual(configured);
  });
});

describe('the body of PLT-75', () => {
  const body = { version: 1, email: 'support@bravynix.com', phone: null, address: null };
  const refused = async (fields: object) =>
    (await validate(plainToInstance(UpdateReceiptContactsDto, { ...body, ...fields }))).map(
      (error) => error.property,
    );

  it.each([
    {},
    { phone: '9000000000' },
    { phone: '+91 90000 00000' },
    { phone: '(080) 2345-6789' },
    { address: '12 MG Road, Bengaluru 560001' },
    { address: '#12, ₹ Complex – 2nd floor\nಎಂ.ಜಿ. ರಸ್ತೆ, मैसूर' },
  ])('takes %o', async (fields) => {
    await expect(refused(fields)).resolves.toEqual([]);
  });

  it.each([
    ['email', null],
    ['email', 'not an address'],
    ['email', 'ಆಶಾ@bravynix.com'],
    ['email', `${'a'.repeat(64)}@${'b'.repeat(63)}.${'c'.repeat(63)}.${'d'.repeat(63)}.com`],
    ['phone', undefined],
    ['phone', ''],
    ['phone', '12345'],
    ['phone', 'call us'],
    ['phone', '1'.repeat(21)],
    ['address', undefined],
    ['address', ''],
    ['address', '   '],
    ['address', 'a'.repeat(201)],
    ['address', '12 MG Road 🏫'],
    ['address', '中央路 12'],
  ])('refuses %s of %o', async (property, value) => {
    await expect(refused({ [property]: value })).resolves.toEqual([property]);
  });
});
