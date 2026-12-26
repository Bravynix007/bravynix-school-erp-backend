import {
  authorStamps,
  type AuthorRef,
  type AuthorStamps,
} from '../../common/http/author-stamps.js';
import type { ReceiptContactDetails, ReceiptContactsRow } from './receipt-contacts.js';

/** PLT-74 and the answer of PLT-75 (API design 10.22c): the details in force, and who last saved them. */
export interface ReceiptContactsResource extends ReceiptContactDetails, AuthorStamps {
  version: number;
}

export function receiptContactsResource(
  row: ReceiptContactsRow,
  inForce: ReceiptContactDetails,
  people: ReadonlyMap<string, AuthorRef>,
): ReceiptContactsResource {
  return { ...inForce, version: row.version, ...authorStamps(row, people) };
}
