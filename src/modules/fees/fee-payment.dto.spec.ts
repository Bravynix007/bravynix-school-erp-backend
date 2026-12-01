import { body, problems } from '../../../test/support/dto-validation.js';
import { CancelReceiptDto, RecordPaymentDto } from './fee-payment.dto.js';

const payment = { amount: '12000.00', paidDate: '2026-05-20', paymentMode: 1 };

describe('RecordPaymentDto', () => {
  it('takes a payment with what is needed, and with everything', async () => {
    expect(await problems(body(RecordPaymentDto, payment))).toEqual([]);
    const full = {
      ...payment,
      paymentMode: 3,
      referenceNo: 'UPI-77',
      note: 'Term 1',
      proofFileId: '0192f5d0-1b2c-7d3e-89ef-1a2b3c4d5e6f',
    };
    expect(await problems(body(RecordPaymentDto, full))).toEqual([]);
  });

  it('reads an upper-case proof file ID as the lower-case one', async () => {
    const dto = await body(RecordPaymentDto, {
      ...payment,
      proofFileId: '0192F5D0-1B2C-7D3E-89EF-1A2B3C4D5E6F',
    });
    expect(dto.proofFileId).toBe('0192f5d0-1b2c-7d3e-89ef-1a2b3c4d5e6f');
  });

  it.each([
    [{ amount: undefined }, 'amount', 'REQUIRED'],
    [{ amount: 12 }, 'amount', 'INVALID_TYPE'],
    [{ amount: '12' }, 'amount', 'INVALID_FORMAT'],
    [{ amount: '-1.00' }, 'amount', 'INVALID_FORMAT'],
    [{ amount: '1.005' }, 'amount', 'INVALID_FORMAT'],
    [{ paidDate: undefined }, 'paidDate', 'REQUIRED'],
    [{ paidDate: '2026-02-30' }, 'paidDate', 'INVALID_FORMAT'],
    [{ paidDate: '20-05-2026' }, 'paidDate', 'INVALID_FORMAT'],
    [{ paymentMode: undefined }, 'paymentMode', 'REQUIRED'],
    [{ paymentMode: '1' }, 'paymentMode', 'INVALID_TYPE'],
    [{ paymentMode: 0 }, 'paymentMode', 'INVALID_CODE'],
    [{ paymentMode: 5 }, 'paymentMode', 'INVALID_CODE'],
    [{ referenceNo: '' }, 'referenceNo', 'TOO_SHORT'],
    [{ referenceNo: 'x'.repeat(101) }, 'referenceNo', 'TOO_LONG'],
    [{ note: 'x'.repeat(501) }, 'note', 'TOO_LONG'],
    [{ proofFileId: 'proof' }, 'proofFileId', 'INVALID_FORMAT'],
  ])('refuses %j (%s %s)', async (fields, field, code) => {
    expect(await problems(body(RecordPaymentDto, { ...payment, ...fields }))).toContainEqual({
      field,
      code,
    });
  });
});

describe('CancelReceiptDto', () => {
  it('takes a reason of 5 to 500 characters', async () => {
    for (const reason of ['12345', 'Cheque bounced', 'x'.repeat(500)]) {
      expect(await problems(body(CancelReceiptDto, { reason }))).toEqual([]);
    }
  });

  it.each([
    [{}, 'REQUIRED'],
    [{ reason: 7 }, 'INVALID_TYPE'],
    [{ reason: 'abcd' }, 'TOO_SHORT'],
    [{ reason: 'x'.repeat(501) }, 'TOO_LONG'],
  ])('refuses %j (%s)', async (sent, code) => {
    expect(await problems(body(CancelReceiptDto, sent))).toContainEqual({ field: 'reason', code });
  });

  it('refuses a reason of five spaces as not a reason', async () => {
    expect(await problems(body(CancelReceiptDto, { reason: '     ' }))).toContainEqual({
      field: 'reason',
      code: 'INVALID_FORMAT',
    });
  });
});
