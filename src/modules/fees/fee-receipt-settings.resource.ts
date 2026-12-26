import type { ReceiptChoices } from './fee-receipt-head.js';

/** What the school's profile gives a receipt. */
export interface ReceiptProfile {
  address: string | null;
  phone: string | null;
  logoUrl: string | null;
  /** False when the profile's logo is a picture a receipt cannot draw (a WebP one, say): none is printed. */
  logoPrintable: boolean;
}

/** FEE-16 and FEE-17 (API design 10.21a): the choice in force, and what the profile holds to choose from. */
export interface FeeReceiptSettingsResource extends ReceiptChoices {
  /** 0 while the Institution has saved none. */
  version: number;
  profile: ReceiptProfile;
}
