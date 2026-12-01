import { AppException } from '../../common/http/app-exception.js';
import { ErrorCode } from '../../common/http/error-codes.js';
import type { Tx } from '../../platform/database/index.js';
import type { SectionDirectory } from '../academic-setup/index.js';

/**
 * The section is one of this class and Institution (404 / 422 `SECTION_NOT_IN_CLASS`), and open when `open` is set (a
 * structure is added to an open section; reading one needs no more than that it exists).
 */
export async function requireSectionOf(
  sections: SectionDirectory,
  tx: Tx,
  sectionId: string,
  classId: string,
  institutionId: string,
  open = false,
): Promise<void> {
  const place = await sections.placeOf(tx, sectionId);
  if (place?.institutionId !== institutionId) throw AppException.notFound();
  if (place.classId !== classId) throw AppException.businessRule(ErrorCode.SECTION_NOT_IN_CLASS);
  if (open && !place.active) throw AppException.referenceInactive('sectionId');
}
