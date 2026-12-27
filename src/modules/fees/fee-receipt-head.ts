import { Injectable } from '@nestjs/common';
import { AppException } from '../../common/http/app-exception.js';
import type { Tx } from '../../platform/database/index.js';
import { InstitutionDirectory, type Letterhead } from '../../platform/tenancy/index.js';
import { FeeReceiptSettingsRepository } from './fee-receipt-settings.repository.js';

/** What an Institution chose to print at the head of its receipts, under its name. */
export interface ReceiptChoices {
  showLogo: boolean;
  showAddress: boolean;
  /** Printed instead of the profile's address; `null` follows the profile. */
  address: string | null;
  showPhone: boolean;
  /** Printed instead of the profile's phone number; `null` follows the profile. */
  phone: string | null;
}

/** An Institution that has saved no choice prints its name alone. */
export const NOTHING_CHOSEN: ReceiptChoices = {
  showLogo: false,
  showAddress: false,
  address: null,
  showPhone: false,
  phone: null,
};

/** The head a receipt freezes: the logo it draws, and the address and the number as its snapshot keeps them. */
export interface ReceiptHead {
  logoFileId: string | null;
  lines: { address?: string; phone?: string };
}

/**
 * An address as the receipt prints it: typed over several lines, each break reads as a comma, so two lines never run
 * into each other. `null` when nothing is left.
 */
function asOneLine(address: string): string | null {
  const parts = address.split(/[\r\n]+/).map((part) => part.replace(/^[\s,]+|[\s,]+$/g, ''));
  return parts.filter((part) => part !== '').join(', ') || null;
}

/** The head these choices give with this profile. A line the school chose but has nothing for is left out. */
export function headOf(choices: ReceiptChoices, profile: Letterhead): ReceiptHead {
  const written = choices.showAddress ? (choices.address ?? profile.address) : null;
  const address = written === null ? null : asOneLine(written);
  const phone = choices.showPhone ? (choices.phone ?? profile.phone) : null;
  return {
    logoFileId: choices.showLogo ? profile.logoFileId : null,
    lines: { ...(address !== null && { address }), ...(phone !== null && { phone }) },
  };
}

/** The head of the next receipt of an Institution, from what it saved and what its profile holds now. */
@Injectable()
export class FeeReceiptHead {
  constructor(
    private readonly settings: FeeReceiptSettingsRepository,
    private readonly institutions: InstitutionDirectory,
  ) {}

  async of(tx: Tx, institutionId: string): Promise<ReceiptHead> {
    const row = await this.settings.find(tx, institutionId);
    if (!row) return { logoFileId: null, lines: {} };
    const profile = await this.institutions.letterhead(tx, institutionId);
    if (!profile) throw AppException.notFound();
    return headOf(choicesOf(row), profile);
  }
}

/** The stored row as the choices it holds. */
export function choicesOf(row: {
  show_logo: boolean;
  show_address: boolean;
  address: string | null;
  show_phone: boolean;
  phone: string | null;
}): ReceiptChoices {
  return {
    showLogo: row.show_logo,
    showAddress: row.show_address,
    address: row.address,
    showPhone: row.show_phone,
    phone: row.phone,
  };
}
