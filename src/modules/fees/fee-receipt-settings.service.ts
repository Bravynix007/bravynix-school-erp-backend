import { Injectable } from '@nestjs/common';
import type { Principal } from '../../common/auth/access-token-verifier.js';
import { AppException } from '../../common/http/app-exception.js';
import { requireVersion } from '../../common/http/require-version.js';
import { Clock } from '../../common/time/clock.js';
import { AuditService } from '../../platform/audit/index.js';
import {
  DatabaseService,
  insertStamp,
  updateStamp,
  type Tx,
} from '../../platform/database/index.js';
import { FileDirectory } from '../../platform/files/index.js';
import { academicYearLabel } from '../../platform/numbering/index.js';
import { printableImage } from '../../platform/pdf/index.js';
import {
  InstitutionDirectory,
  ScopeService,
  type InstitutionContext,
} from '../../platform/tenancy/index.js';
import { AcademicYearDirectory } from '../academic-setup/index.js';
import { choicesOf, headOf, NOTHING_CHOSEN, type ReceiptChoices } from './fee-receipt-head.js';
import type {
  FeeReceiptChoicesDto,
  UpdateFeeReceiptSettingsDto,
} from './fee-receipt-settings.dto.js';
import {
  FeeReceiptSettingsRepository,
  type FeeReceiptSettingsRow,
} from './fee-receipt-settings.repository.js';
import type { FeeReceiptSettingsResource } from './fee-receipt-settings.resource.js';
import { renderReceiptPdf } from './fee-receipt.pdf.js';
import { sampleReceipt } from './fee-receipt.sample.js';

const columnsOf = (choices: ReceiptChoices) => ({
  show_logo: choices.showLogo,
  show_address: choices.showAddress,
  address: choices.address,
  show_phone: choices.showPhone,
  phone: choices.phone,
});

/**
 * FEE-16 to FEE-18 (PRD 8.4, API design 10.21a): what a school adds to the head of its fee receipts, and a preview of
 * the receipt that choice gives. A change reaches the receipts made after it; a receipt already made keeps its head.
 */
@Injectable()
export class FeeReceiptSettingsService {
  constructor(
    private readonly database: DatabaseService,
    private readonly scope: ScopeService,
    private readonly settings: FeeReceiptSettingsRepository,
    private readonly institutions: InstitutionDirectory,
    private readonly files: FileDirectory,
    private readonly years: AcademicYearDirectory,
    private readonly audit: AuditService,
    private readonly clock: Clock,
  ) {}

  /** FEE-16 */
  async find(principal: Principal, institutionId: string): Promise<FeeReceiptSettingsResource> {
    const context = await this.scope.requireInstitution(principal, institutionId);
    const profile = await this.profileOf(context);
    const row = await this.database.transaction(context.tenant, (tx) =>
      this.settings.find(tx, institutionId),
    );
    return resourceOf(row, profile);
  }

  /** FEE-17: the version is checked first (409 `VERSION_CONFLICT`). Saving what is already saved writes nothing. */
  async save(
    principal: Principal,
    institutionId: string,
    { version, ...choices }: UpdateFeeReceiptSettingsDto,
  ): Promise<FeeReceiptSettingsResource> {
    const context = await this.scope.requireInstitution(principal, institutionId);
    // Read first: a store that fails leaves nothing saved, so what the school is told is what is so.
    const profile = await this.profileOf(context);
    const current = await this.database.transaction(context.tenant, async (tx) => {
      const row = await this.settings.find(tx, institutionId, true);
      requireVersion({ version: row?.version ?? 0 }, version);
      const before = row ? choicesOf(row) : NOTHING_CHOSEN;
      const changed = (Object.keys(before) as (keyof ReceiptChoices)[]).some(
        (key) => before[key] !== choices[key],
      );
      if (row && !changed) return row;
      const saved = await this.write(tx, principal, context, row, choices);
      await this.audit.record(tx, {
        action: 'fee_receipt_settings.update',
        societyId: context.societyId,
        institutionId,
        entityType: 'fee_receipt_settings',
        entityId: saved.id,
        before: { ...before },
        after: { ...choices },
      });
      return saved;
    });
    return resourceOf(current, profile);
  }

  /** FEE-18: a receipt of a sample payment with this choice, saved or not. */
  async preview(
    principal: Principal,
    institutionId: string,
    choices: FeeReceiptChoicesDto,
  ): Promise<Buffer> {
    const context = await this.scope.requireInstitution(principal, institutionId);
    const { snapshot, logoKey } = await this.database.transaction(context.tenant, async (tx) => {
      const institution = await this.institutions.find(tx, institutionId);
      const profile = await this.institutions.letterhead(tx, institutionId);
      if (!institution || !profile) throw AppException.notFound();
      const head = headOf(choices, profile);
      const today = this.clock.todayIst();
      const year = await this.years.overlapping(tx, institutionId, today, today);
      return {
        snapshot: sampleReceipt(
          { name: institution.name, code: institution.code, ...head.lines },
          academicYearLabel(year?.startDate ?? today, year?.endDate ?? today),
          today,
        ),
        logoKey: await this.files.keyOf(tx, head.logoFileId),
      };
    });
    return renderReceiptPdf(snapshot, null, await this.files.read(logoKey));
  }

  private async write(
    tx: Tx,
    principal: Principal,
    context: InstitutionContext,
    row: FeeReceiptSettingsRow | undefined,
    choices: ReceiptChoices,
  ): Promise<FeeReceiptSettingsRow> {
    if (row) {
      return this.settings.update(tx, row.id, {
        ...columnsOf(choices),
        ...updateStamp(principal.personId),
      });
    }
    const saved = await this.settings.insert(tx, {
      society_id: context.societyId,
      institution_id: context.institutionId,
      ...columnsOf(choices),
      ...insertStamp(principal.personId),
    });
    // Another save made the first row between the read and this insert.
    if (!saved) throw AppException.versionConflict(1);
    return saved;
  }

  /** What the profile holds to choose from. The logo is read from the store with no transaction open. */
  private async profileOf({
    tenant,
    institutionId,
  }: InstitutionContext): Promise<FeeReceiptSettingsResource['profile']> {
    const { address, phone, logoUrl, logoKey } = await this.database.transaction(
      tenant,
      async (tx) => {
        const profile = await this.institutions.letterhead(tx, institutionId);
        if (!profile) throw AppException.notFound();
        const { logoFileId } = profile;
        const urls =
          logoFileId === null ? undefined : await this.files.publicUrls(tx, [logoFileId]);
        return {
          ...profile,
          logoUrl: urls?.get(logoFileId!) ?? null,
          logoKey: await this.files.keyOf(tx, logoFileId),
        };
      },
    );
    const logo = await this.files.read(logoKey);
    return { address, phone, logoUrl, logoPrintable: logo !== null && printableImage(logo) };
  }
}

/** The row as FEE-16 answers it: version 0 and nothing chosen until the school first saves. */
function resourceOf(
  row: FeeReceiptSettingsRow | undefined,
  profile: FeeReceiptSettingsResource['profile'],
): FeeReceiptSettingsResource {
  return { version: row?.version ?? 0, ...(row ? choicesOf(row) : NOTHING_CHOSEN), profile };
}
