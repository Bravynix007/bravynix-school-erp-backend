/** What an Institution's profile gives for the head of a printed page (PRD 8.4). */
export interface Letterhead {
  logoFileId: string | null;
  /** The postal address on one line, `12 Temple Road, Jayanagar, Bengaluru 560041`. */
  address: string | null;
  phone: string | null;
}

/** The parts of an address on one line, the pincode beside the city; `null` when there are none. */
export function postalAddress(parts: {
  line1: string | null;
  line2: string | null;
  city: string | undefined;
  pincode: string | null;
}): string | null {
  const place = [parts.city, parts.pincode].filter(Boolean).join(' ');
  return [parts.line1, parts.line2, place].filter(Boolean).join(', ') || null;
}

/**
 * The phone number as a page prints it: the mobile number with its country code (an Indian one in two groups of
 * five, `+91 90000 00000`), else the telephone number as it was typed.
 */
export function printedPhone(
  countryCode: string | null,
  number: string | null,
  telephone: string | null,
): string | null {
  if (number === null) return telephone;
  if (countryCode === null) return number;
  const grouped =
    countryCode === '91' && number.length === 10
      ? `${number.slice(0, 5)} ${number.slice(5)}`
      : number;
  return `+${countryCode} ${grouped}`;
}
