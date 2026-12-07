import { Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import type { Tx } from '../database/index.js';
import {
  ENQUIRY_WIDTH,
  FEE_RECEIPT_WIDTH,
  PLATFORM_INVOICE_WIDTH,
  SequenceType,
  financialYearOf,
  enquiryPrefix,
  feeReceiptPrefix,
  formatNumber,
  platformInvoicePrefix,
} from './numbering.rules.js';

/**
 * Gap-free numbers (SDD 10.4). A number is taken inside the transaction that
 * uses it: the counter row is locked until that transaction ends, so two
 * callers never get the same number, and a rollback hands the number back.
 */
@Injectable()
export class NumberSequenceService {
  /**
   * The next platform invoice number for the financial year of `day`, for
   * example `BNX/FY2026-27/0007`. The counter starts at 1 each April.
   */
  async nextPlatformInvoice(tx: Tx, day: string): Promise<string> {
    const year = financialYearOf(day);
    const prefix = platformInvoicePrefix(year);
    const taken = await this.take(tx, SequenceType.PlatformInvoice, year.key, prefix);
    return formatNumber(taken.prefix, taken.issued, PLATFORM_INVOICE_WIDTH);
  }

  /**
   * The next receipt number of an Institution's academic year, for example `GVS/2026-27/000123`, and the number alone
   * (`receipt_seq`). The counter starts at 1 each year. The prefix is frozen when the year's first receipt is numbered,
   * so a later change of the Institution's code never makes two spellings in one year.
   */
  async nextFeeReceipt(
    tx: Tx,
    scope: { societyId: string; institutionId: string; institutionCode: string; yearLabel: string },
  ): Promise<{ receiptNo: string; receiptSeq: number }> {
    const taken = await this.take(
      tx,
      SequenceType.FeeReceipt,
      scope.yearLabel,
      feeReceiptPrefix(scope.institutionCode, scope.yearLabel),
      scope,
    );
    return {
      receiptNo: formatNumber(taken.prefix, taken.issued, FEE_RECEIPT_WIDTH),
      receiptSeq: taken.issued,
    };
  }

  /**
   * The next admission enquiry number of an Institution's academic year, for example `ENQ/2026-27/0012` (PRD 7.13).
   * The counter starts at 1 each year; the year label is the one receipts use (`academicYearLabel`).
   */
  async nextAdmissionEnquiry(
    tx: Tx,
    scope: { societyId: string; institutionId: string; yearLabel: string },
  ): Promise<string> {
    const taken = await this.take(
      tx,
      SequenceType.AdmissionEnquiry,
      scope.yearLabel,
      enquiryPrefix(scope.yearLabel),
      scope,
    );
    return formatNumber(taken.prefix, taken.issued, ENQUIRY_WIDTH);
  }

  /**
   * One insert that either starts the counter at 1 or moves it on; both lock
   * the row, and the `returning` clause reads the number this call took and the
   * prefix the counter holds (the one it was started with).
   */
  private async take(
    tx: Tx,
    type: SequenceType,
    periodKey: string,
    prefix: string,
    owner?: { societyId: string; institutionId: string },
  ): Promise<{ issued: number; prefix: string }> {
    const { rows } = await sql<{ issued: number; prefix: string }>`
      insert into number_sequences (sequence_type, society_id, institution_id, period_key, prefix, next_value)
      values (${type}, ${owner?.societyId ?? null}, ${owner?.institutionId ?? null}, ${periodKey}, ${prefix}, 2)
      on conflict on constraint uq_number_sequences_scope
      do update set next_value = number_sequences.next_value + 1
      returning next_value - 1 as issued, prefix
    `.execute(tx);
    return { issued: Number(rows[0]!.issued), prefix: rows[0]!.prefix };
  }
}
