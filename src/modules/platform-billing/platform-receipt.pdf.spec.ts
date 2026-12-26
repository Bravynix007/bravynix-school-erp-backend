import {
  platformReceiptLines,
  receiptAmount,
  renderPlatformReceipt,
  type PlatformReceipt,
} from './platform-receipt.pdf.js';

const receipt: PlatformReceipt = {
  issuer: { name: 'Bravynix', phone: '00000 00000', email: 'support@bravynix.com' },
  invoiceNo: 'BNX/FY2026-27/0007',
  // 18:45 UTC on 30 October is 00:15 the next day in India.
  issuedAt: new Date('2026-10-30T18:45:00.000Z'),
  societyName: 'Sunrise Trust',
  institutionName: 'Green Valley',
  periodStartDate: '2026-04-01',
  periodEndDate: '2027-03-31',
  studentCount: 300,
  ratePerStudentAmount: '500.00',
  baseAmount: '150000.00',
  adjustmentAmount: '-500.00',
  adjustmentNote: 'Opening discount',
  totalAmount: '149500.00',
  paidDate: '2026-10-30',
  paymentMode: 2,
  paymentReference: 'UTR 4821',
};

const labels = (lines: { label: string }[]) => lines.map((line) => line.label);

describe('the receipt of a platform due', () => {
  it('writes an amount with Indian grouping and no rupee sign, and a discount with its sign', () => {
    expect(receiptAmount('1234567.50')).toBe('Rs. 12,34,567.50');
    expect(receiptAmount('-500.00')).toBe('- Rs. 500.00');
    expect(receiptAmount('0.00')).toBe('Rs. 0.00');
  });

  it('says what was paid, by whom, for what and when it was issued in India time', () => {
    expect(platformReceiptLines(receipt)).toEqual([
      { label: 'Invoice no.', value: 'BNX/FY2026-27/0007' },
      { label: 'Issued on', value: '31-10-2026, 00:15 IST' },
      { label: 'Received from', value: 'Sunrise Trust' },
      { label: 'Institution', value: 'Green Valley' },
      { label: 'Period', value: '01-04-2026 to 31-03-2027' },
      { label: 'Students', value: '300 x Rs. 500.00 = Rs. 1,50,000.00' },
      { label: 'Adjustment', value: '- Rs. 500.00' },
      { label: 'Adjustment note', value: 'Opening discount' },
      { label: 'Amount paid', value: 'Rs. 1,49,500.00' },
      { label: 'Date of payment', value: '30-10-2026' },
      { label: 'Payment mode', value: 'Bank transfer' },
      { label: 'Reference', value: 'UTR 4821' },
    ]);
  });

  it('leaves out an adjustment of nothing and a reference there is none of, and never speaks of GST or tax', () => {
    const lines = platformReceiptLines({
      ...receipt,
      adjustmentAmount: '0.00',
      adjustmentNote: null,
      paymentReference: null,
    });
    expect(labels(lines)).not.toContain('Adjustment');
    expect(labels(lines)).not.toContain('Reference');
    expect(JSON.stringify(lines)).not.toMatch(/gst|tax/i);
  });

  it.each([
    ['Guru Nanak Public School, ਪੰਜਾਬ', 'NotoSansGurmukhi'],
    ['Harpreet (ਹਰਪ੍ਰੀਤ) Singh Trust', 'NotoSansGurmukhi'],
    ['Sri Chaitanya (శ్రీ చైతన్య) Trust', 'NotoSansTelugu'],
    ['A தமிழ் ਪੰਜਾਬ', 'NotoSansGurmukhi'],
  ])('draws a Society and a school named %s', async (name, font) => {
    const pdf = await renderPlatformReceipt({
      ...receipt,
      societyName: name,
      institutionName: name,
      adjustmentNote: name,
    });
    expect(pdf.toString('latin1')).toContain(font);
  });

  it('draws a one-page PDF with the logo, with or without contact details', async () => {
    for (const issuer of [
      receipt.issuer,
      { name: 'Bravynix' },
      { ...receipt.issuer, address: 'MG Road' },
    ]) {
      const pdf = await renderPlatformReceipt({ ...receipt, issuer });
      const text = pdf.toString('latin1');
      expect(text.startsWith('%PDF-')).toBe(true);
      expect(text).toContain('/Subtype /Image');
      expect(text.match(/\/Type \/Page\b/g)).toHaveLength(1);
    }
  });
});
