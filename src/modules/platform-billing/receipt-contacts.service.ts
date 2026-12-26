import { Injectable } from '@nestjs/common';
import type { Principal } from '../../common/auth/access-token-verifier.js';
import { authorIdsOf } from '../../common/http/author-stamps.js';
import { requireVersion } from '../../common/http/require-version.js';
import { AuditService } from '../../platform/audit/index.js';
import { DatabaseService, platformTenant, type Tx } from '../../platform/database/index.js';
import { PersonDirectory } from '../../platform/identity/index.js';
import type { UpdateReceiptContactsDto } from './receipt-contacts.dto.js';
import {
  receiptContactsResource,
  type ReceiptContactsResource,
} from './receipt-contacts.resource.js';
import { ReceiptContacts, type ReceiptContactsRow } from './receipt-contacts.js';

/** PLT-74 and PLT-75 (API design 10.22b): Super Admin reads and changes the contact details printed on a receipt. */
@Injectable()
export class ReceiptContactsService {
  constructor(
    private readonly database: DatabaseService,
    private readonly contacts: ReceiptContacts,
    private readonly people: PersonDirectory,
    private readonly audit: AuditService,
  ) {}

  /** PLT-74 */
  async find(principal: Principal): Promise<ReceiptContactsResource> {
    return this.database.transaction(platformTenant(principal), async (tx) =>
      this.resource(tx, await this.contacts.row(tx)),
    );
  }

  /**
   * PLT-75: `version` is checked first (409 `VERSION_CONFLICT`). Saving what is already saved writes nothing. Receipts
   * issued before keep their details.
   */
  async update(
    principal: Principal,
    { version, email, phone, address }: UpdateReceiptContactsDto,
  ): Promise<ReceiptContactsResource> {
    return this.database.transaction(platformTenant(principal), async (tx) => {
      let row = await this.contacts.row(tx, true);
      requireVersion(row, version);
      if (row.email !== email || row.phone !== phone || row.address !== address) {
        const before = this.contacts.inForce(row);
        row = await this.contacts.save(tx, { email, phone, address }, principal.personId);
        await this.audit.record(tx, {
          action: 'receipt_contacts.update',
          societyId: null,
          institutionId: null,
          entityType: 'receipt_contacts',
          entityId: row.id,
          before: { ...before },
          after: { email, phone, address },
        });
      }
      return this.resource(tx, row);
    });
  }

  private async resource(tx: Tx, row: ReceiptContactsRow): Promise<ReceiptContactsResource> {
    const people = await this.people.describe(authorIdsOf([row]), tx);
    return receiptContactsResource(row, this.contacts.inForce(row), people);
  }
}
