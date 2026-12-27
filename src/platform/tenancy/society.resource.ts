import {
  authorStamps,
  type AuthorRef,
  type AuthorStamps,
} from '../../common/http/author-stamps.js';
import type { Phone } from '../../common/validation/phone.dto.js';
import { totalHeadCounts, type HeadCounts } from './head-counts.js';
import type { SocietyInstitution, SocietyRow } from './society.repository.js';

/** The Society as the API shows it (API design 10.4b). Every field is present; empty ones are `null`. */
export interface SocietyResource extends AuthorStamps {
  id: string;
  code: string;
  name: string;
  description: string | null;
  email: string | null;
  phone: Phone | null;
  website: string | null;
  foundedDate: string | null;
  address: { line1: string | null; line2: string | null; pincode: string | null };
  status: number;
  /** 0 none, 1 a deletion is scheduled, 2 it is running, 3 the Society is deleted: only its tombstone is left. */
  deletionStatus: number;
  /** When the deletion finished; `null` before that. */
  deletedAt: string | null;
  /** `['owners']` while the Society's Owners are blocked, else empty. */
  blockedSections: 'owners'[];
  institutionCount: number;
  /** What the Society still owes BravyNix: the total of its dues that are still Due (PLT-03, PLT-04, PLT-05). */
  outstandingDuesAmount: string;
  /** The logo set by PLT-48 (purpose 1), or `null`. */
  logoFileId: string | null;
  /** Where anyone can load the logo (a public address, not a link that expires), or `null` while there is none. */
  logoUrl: string | null;
  version: number;
}

/** One row of the PLT-02 list, with the people of its active Institutions. */
export interface SocietySummary extends AuthorStamps, HeadCounts {
  id: string;
  code: string;
  name: string;
  status: number;
  /** As on `SocietyResource`. */
  deletionStatus: number;
  /** The Society's Owners are blocked. */
  blocked: boolean;
  institutionCount: number;
  /** What the Society still owes BravyNix: the total of its dues that are still Due (PLT-02). */
  outstandingDuesAmount: string;
  /** Where anyone can load the Society's logo (PLT-48), or `null` while there is none. */
  logoUrl: string | null;
}

/** PLT-03 and PLT-04: the totals are of the active Institutions; each Institution carries its own. */
export interface SocietyDetail extends SocietyResource, HeadCounts {
  institutions: ({
    id: string;
    code: string;
    name: string;
    status: number;
    blockedSections: ('staff' | 'students')[];
  } & HeadCounts)[];
  owners: { id: string; displayName: string; email: string; accountStatus: number }[];
}

export type People = ReadonlyMap<string, AuthorRef>;

export function societyResource(
  row: SocietyRow,
  people: People,
  outstandingDuesAmount: string,
  logoUrl: string | null,
): SocietyResource {
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    description: row.description,
    email: row.email,
    phone:
      row.country_code !== null && row.phone_number !== null
        ? { countryCode: row.country_code, number: row.phone_number }
        : null,
    website: row.website,
    foundedDate: row.founded_date,
    address: { line1: row.address_line_1, line2: row.address_line_2, pincode: row.pincode },
    status: row.status,
    deletionStatus: row.deletion_status,
    deletedAt: row.deleted_at?.toISOString() ?? null,
    blockedSections: row.owners_blocked ? ['owners'] : [],
    institutionCount: row.institution_count,
    outstandingDuesAmount,
    logoFileId: row.logo_file_id,
    logoUrl,
    version: row.version,
    ...authorStamps(row, people),
  };
}

export function societySummary(
  row: SocietyRow,
  people: People,
  outstandingDuesAmount: string,
  logoUrl: string | null,
  counts: HeadCounts,
): SocietySummary {
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    status: row.status,
    deletionStatus: row.deletion_status,
    blocked: row.owners_blocked,
    institutionCount: row.institution_count,
    outstandingDuesAmount,
    logoUrl,
    ...counts,
    ...authorStamps(row, people),
  };
}

/** The Society's Institutions as PLT-04 lists them, and the totals of the active ones. */
export function institutionsOf(
  institutions: readonly SocietyInstitution[],
  counts: ReadonlyMap<string, HeadCounts>,
): Pick<SocietyDetail, 'institutions' | keyof HeadCounts> {
  const list = institutions.map(({ id, code, name, status, staff_blocked, students_blocked }) => ({
    id,
    code,
    name,
    status,
    blockedSections: [
      ...(staff_blocked ? (['staff'] as const) : []),
      ...(students_blocked ? (['students'] as const) : []),
    ],
    ...counts.get(id)!,
  }));
  return { institutions: list, ...totalHeadCounts(list.filter(({ status }) => status === 1)) };
}
