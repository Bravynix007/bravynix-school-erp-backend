import { RoleCode } from '../../common/auth/roles.js';
import { AppException } from '../../common/http/app-exception.js';
import { FieldErrorCode } from '../../common/http/error-codes.js';
import { fieldError } from '../../common/validation/field-error.js';

/** Who a banner is for (DDD 9.8): 1 Everyone, 2 Parents, 3 Staff. */
export const AdAudience = { Everyone: 1, Parents: 2, Staff: 3 } as const;
export const AD_AUDIENCES = [1, 2, 3] as const;

/** Who may change a banner (PRD 7.14): 1 the Society's, shown in every Institution; 2 one Institution's. */
export const AdScope = { Society: 1, Institution: 2 } as const;
export const AD_SCOPES = [1, 2] as const;

export const MAX_TITLE = 100;
export const MAX_URL = 2048;
export const MAX_DISPLAY_ORDER = 999;

/** A banner's address (a link or the address a picture was copied from) is https and nothing else (DDD 9.8). */
export const HTTPS_URL = /^https:\/\/\S+$/;

/** A scope and its Institution go together: an Institution exactly when the scope is 2 (400 on `institutionId`). */
export function checkScope(scope: number, institutionId: string | null | undefined): void {
  if (scope === AdScope.Institution && !institutionId) {
    throw AppException.validation([fieldError('institutionId', FieldErrorCode.REQUIRED)]);
  }
  if (scope === AdScope.Society && institutionId) {
    throw AppException.validation([fieldError('institutionId', FieldErrorCode.FIELD_NOT_ALLOWED)]);
  }
}

/** The end is not before the start (400 `OUT_OF_RANGE` on `endDate`). */
export function checkDates(startDate: string, endDate: string): void {
  if (endDate < startDate) {
    throw AppException.validation([fieldError('endDate', FieldErrorCode.OUT_OF_RANGE)]);
  }
}

/** Whether the caller may change a banner they can see: the Owner any, an Admin only an Institution's (PRD 7.14). */
export function mayEdit(role: RoleCode | null, scope: number): boolean {
  if (role === RoleCode.SocietyOwner) return true;
  return role === RoleCode.InstitutionAdmin && scope === AdScope.Institution;
}

/** Whether a banner is in the carousel today: active, and today is one of its days (`YYYY-MM-DD` compares as text). */
export function isLive(
  banner: { status: number; start_date: string; end_date: string },
  today: string,
): boolean {
  return banner.status === 1 && banner.start_date <= today && today <= banner.end_date;
}

/** The audiences a role sees in the carousel: parents those for everyone and parents, staff those for everyone and staff. */
export function carouselAudiences(role: RoleCode | null): readonly number[] {
  switch (role) {
    case RoleCode.StudentParent:
      return [AdAudience.Everyone, AdAudience.Parents];
    case RoleCode.TeacherStaff:
    case RoleCode.SocietyOwner:
    case RoleCode.InstitutionAdmin:
      return [AdAudience.Everyone, AdAudience.Staff];
    default:
      return [];
  }
}
