import { Injectable } from '@nestjs/common';
import type { Selectable } from 'kysely';
import { AppConfig } from '../../config/app-config.js';
import { updateStamp, type Tx } from '../../platform/database/index.js';
import type { ReceiptContactsTable } from './billing.tables.js';

export type ReceiptContactsRow = Selectable<ReceiptContactsTable>;

/** How to reach BravyNix, as a receipt prints it. */
export interface ReceiptContactDetails {
  email: string;
  phone: string | null;
  address: string | null;
}

/** The columns by which a due keeps the details its receipt was issued with. */
export interface KeptReceiptContacts {
  receipt_email: string | null;
  receipt_phone: string | null;
  receipt_address: string | null;
}

/** What a due holds once it has no receipt. */
export const NO_KEPT_CONTACTS = {
  receipt_email: null,
  receipt_phone: null,
  receipt_address: null,
} satisfies KeptReceiptContacts;

/**
 * The contact details of a receipt (PRD 9.3): what Super Admin saved (PLT-75), else what the server is configured
 * with. A receipt prints what its due kept when it was issued; queries run in the caller's transaction.
 */
@Injectable()
export class ReceiptContacts {
  constructor(private readonly config: AppConfig) {}

  /** The one row; `lock` holds it until the transaction ends. */
  async row(tx: Tx, lock = false): Promise<ReceiptContactsRow> {
    const query = tx.selectFrom('receipt_contacts').selectAll();
    return (lock ? query.forUpdate() : query).executeTakeFirstOrThrow();
  }

  async save(
    tx: Tx,
    details: ReceiptContactDetails,
    personId: string,
  ): Promise<ReceiptContactsRow> {
    return tx
      .updateTable('receipt_contacts')
      .set({ ...details, ...updateStamp(personId) })
      .returningAll()
      .executeTakeFirstOrThrow();
  }

  /** The details a receipt issued now would print. */
  inForce(row: ReceiptContactsRow): ReceiptContactDetails {
    return row.email === null
      ? this.configured()
      : { email: row.email, phone: row.phone, address: row.address };
  }

  /** What a due whose receipt is issued now keeps. */
  async toKeep(tx: Tx): Promise<KeptReceiptContacts> {
    const { email, phone, address } = this.inForce(await this.row(tx));
    return { receipt_email: email, receipt_phone: phone, receipt_address: address };
  }

  /** What the receipt of this due prints; one issued before details were kept prints the configured ones. */
  printedFor(due: KeptReceiptContacts): ReceiptContactDetails {
    return due.receipt_email === null
      ? this.configured()
      : { email: due.receipt_email, phone: due.receipt_phone, address: due.receipt_address };
  }

  private configured(): ReceiptContactDetails {
    const { env } = this.config;
    return {
      email: env.RECEIPT_ISSUER_EMAIL,
      phone: env.RECEIPT_ISSUER_PHONE ?? null,
      address: env.RECEIPT_ISSUER_ADDRESS ?? null,
    };
  }
}
