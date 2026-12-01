import { AppException } from '../../common/http/app-exception.js';
import { ErrorCode, FieldErrorCode } from '../../common/http/error-codes.js';
import { MAX_CENTS, toCents } from '../../common/money/money.js';
import { fieldError } from '../../common/validation/field-error.js';
import { isDuplicateOn } from '../../platform/database/index.js';
import type { YearSpan } from '../academic-setup/index.js';

/** What a structure applies to (API design 10.17): 1 the whole class, 2 one section. */
export const ApplyTo = { WholeClass: 1, WholeSection: 2 } as const;
export const APPLY_TO_VALUES = [ApplyTo.WholeClass, ApplyTo.WholeSection] as const;

/** The most categories and instalments a structure holds (API design 10.17, DDD 9.9). */
export const MAX_CATEGORIES = 20;
export const MAX_INSTALMENTS = 12;

export interface CategoryInput {
  categoryName: string;
  amount: string;
  discountAmount?: string;
  displayOrder?: number;
}

export interface InstalmentInput {
  instalmentNo: number;
  dueDate: string;
}

/** The section a structure names: required for a section, not allowed for a class (400 on `sectionId`). */
export function requireApplyTo(applyTo: number, sectionId: string | undefined): void {
  if (applyTo === ApplyTo.WholeSection && sectionId === undefined) {
    throw AppException.validation([fieldError('sectionId', FieldErrorCode.REQUIRED)]);
  }
  if (applyTo === ApplyTo.WholeClass && sectionId !== undefined) {
    throw AppException.validation([fieldError('sectionId', FieldErrorCode.FIELD_NOT_ALLOWED)]);
  }
}

/**
 * The categories of a structure: each amount above zero ("Please enter a valid amount") and each discount from zero to
 * its amount, as 400 on the field; no name used twice, in any letter case (409 `DUPLICATE_CATEGORY`); the net total
 * within what the column holds (400 on `categories`). Answers the net total in paise.
 */
export function requireCategories(categories: readonly CategoryInput[]): bigint {
  const errors = categories.flatMap((category, index) => {
    const amount = toCents(category.amount);
    const discount = toCents(category.discountAmount ?? '0.00');
    return [
      ...(amount <= 0n
        ? [fieldError(`categories[${String(index)}].amount`, FieldErrorCode.OUT_OF_RANGE)]
        : []),
      ...(discount > amount
        ? [fieldError(`categories[${String(index)}].discountAmount`, FieldErrorCode.OUT_OF_RANGE)]
        : []),
    ];
  });
  if (errors.length > 0) throw AppException.validation(errors);
  const names = new Set(categories.map(({ categoryName }) => categoryName.trim().toLowerCase()));
  if (names.size !== categories.length) throw AppException.conflict(ErrorCode.DUPLICATE_CATEGORY);
  const total = categories.reduce(
    (sum, { amount, discountAmount }) => sum + toCents(amount) - toCents(discountAmount ?? '0.00'),
    0n,
  );
  const gross = categories.reduce((sum, { amount }) => sum + toCents(amount), 0n);
  if (gross > MAX_CENTS) {
    throw AppException.validation([fieldError('categories', FieldErrorCode.OUT_OF_RANGE)]);
  }
  return total;
}

/**
 * The instalment plan: numbered 1, 2, 3 and so on in order (400 `INVALID_VALUE` on the number that is wrong), each
 * date inside the academic year (422 `INSTALMENT_DATE_OUTSIDE_YEAR`), each later than the one before (422
 * `INSTALMENT_DATES_NOT_ASCENDING`).
 */
export function requireInstalments(instalments: readonly InstalmentInput[], year: YearSpan): void {
  const errors = instalments.flatMap(({ instalmentNo }, index) =>
    instalmentNo === index + 1
      ? []
      : [fieldError(`instalments[${String(index)}].instalmentNo`, FieldErrorCode.INVALID_VALUE)],
  );
  if (errors.length > 0) throw AppException.validation(errors);
  if (instalments.some(({ dueDate }) => dueDate < year.startDate || dueDate > year.endDate)) {
    throw AppException.businessRule(ErrorCode.INSTALMENT_DATE_OUTSIDE_YEAR);
  }
  if (
    instalments.some(
      ({ dueDate }, index) => index > 0 && dueDate <= instalments[index - 1]!.dueDate,
    )
  ) {
    throw AppException.businessRule(ErrorCode.INSTALMENT_DATES_NOT_ASCENDING);
  }
}

/**
 * The database keeps the rules no race can break: one active structure per class or section and year (409
 * `FEE_STRUCTURE_EXISTS`), and one active category of a name per structure (409 `DUPLICATE_CATEGORY`).
 */
export function translateFeeStructureError(error: unknown): unknown {
  if (isDuplicateOn(error, 'uq_fee_structures_')) {
    return AppException.conflict(ErrorCode.FEE_STRUCTURE_EXISTS);
  }
  if (isDuplicateOn(error, 'uq_fee_structure_categories_name')) {
    return AppException.conflict(ErrorCode.DUPLICATE_CATEGORY);
  }
  return error;
}
