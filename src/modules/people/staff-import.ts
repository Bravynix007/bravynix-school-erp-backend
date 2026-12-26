import { Injectable } from '@nestjs/common';
import { AppException } from '../../common/http/app-exception.js';
import { ErrorCode } from '../../common/http/error-codes.js';
import { message } from '../../common/i18n/messages.js';
import type { TenantContext, Tx } from '../../platform/database/index.js';
import { MasterReferences } from '../../platform/masters/index.js';
import type { InstitutionContext } from '../../platform/tenancy/index.js';
import { csvFile } from './import.csv.js';
import type { ImportBatch, ImportKind, ImportScope, SavedRow } from './import.kind.js';
import { IMPORT_COUNTRY_CODE, problem, type RowProblem } from './import.rules.js';
import {
  checkStaffRow,
  NameIndex,
  STAFF_HEADER,
  STAFF_SAMPLE,
  type ImportedStaff,
} from './staff-import.rules.js';
import type { CreateStaffDto } from './staff.dto.js';
import { StaffService, translateStaffError } from './staff.service.js';

/** The staff file (API design 10.8): each row is one staff member, added as STF-02 adds one. */
@Injectable()
export class StaffImport implements ImportKind<ImportedStaff> {
  readonly header = STAFF_HEADER;

  constructor(
    private readonly staff: StaffService,
    private readonly masters: MasterReferences,
  ) {}

  sample(): string {
    return csvFile(STAFF_HEADER, STAFF_SAMPLE);
  }

  /** As for STF-02, a Society Owner's import also reaches a deactivated Institution it may replace a record from. */
  async tenantOf(context: InstitutionContext, roleCode: number): Promise<TenantContext> {
    const closed = await this.staff.closedHomes(roleCode, context.tenant);
    return { ...context.tenant, institutionIds: [context.institutionId, ...closed] };
  }

  async batch(tx: Tx, { context, tenant, by }: ImportScope): Promise<ImportBatch<ImportedStaff>> {
    const lists = {
      categories: new NameIndex(await this.masters.shownNames(tx, 'class-categories')),
      designations: new NameIndex(await this.masters.shownNames(tx, 'designations')),
    };
    const closed = (tenant.institutionIds ?? []).filter((id) => id !== context.institutionId);
    return {
      check: (cells) => checkStaffRow(cells, lists),
      // Rows of staff take no lock in common with one another or with another write.
      hold: () => Promise.resolve(),
      save: async (person): Promise<SavedRow> => {
        const added = await this.staff.addWithin(
          tx,
          by,
          context,
          newStaff(person, context.institutionId),
          closed,
        );
        return { welcome: () => this.staff.welcome(added), overCapacity: false };
      },
    };
  }

  refusal(error: unknown): RowProblem | null {
    return staffRowProblem(error);
  }
}

/** The body of STF-02 that a row stands for. */
function newStaff(person: ImportedStaff, institutionId: string): CreateStaffDto {
  const { phone, ...details } = person;
  return {
    ...details,
    homeInstitutionId: institutionId,
    mobile: { countryCode: IMPORT_COUNTRY_CODE, number: phone },
  };
}

const emailProblem = (text: string, fix = 'Use another email, or remove the row.'): RowProblem =>
  problem('Email', text, fix);

/** `ImportKind.refusal` for a staff row. */
export function staffRowProblem(error: unknown): RowProblem | null {
  const refused = translateStaffError(error);
  if (!(refused instanceof AppException)) return null;
  switch (refused.code) {
    case ErrorCode.EMPLOYEE_ID_TAKEN:
      return problem(
        'EmployeeID',
        'EmployeeID is already used by another staff member',
        'Give this person their own EmployeeID, or leave it empty.',
      );
    case ErrorCode.DUPLICATE:
      return emailProblem(
        'This person is already on your staff',
        'Remove the row. Change their details on their profile.',
      );
    case ErrorCode.ROLE_CONFLICT:
      return emailProblem('Email belongs to an account that cannot also be staff');
    case 'ACCOUNT_BLOCKED':
    case ErrorCode.INVALID_STATE:
    case ErrorCode.EMAIL_IN_USE:
      return emailProblem('Email belongs to an account that cannot be linked');
    case ErrorCode.REFERENCE_INACTIVE:
      return problem(null, message(refused.code), 'Upload the file again.');
    default:
      return null;
  }
}
