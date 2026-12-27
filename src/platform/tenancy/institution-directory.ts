import { Injectable } from '@nestjs/common';
import { AppException } from '../../common/http/app-exception.js';
import type { Tx } from '../database/index.js';
import { MasterReferences } from '../masters/index.js';
import { totalHeadCounts } from './head-counts.js';
import { InstitutionRepository } from './institution.repository.js';
import { postalAddress, printedPhone, type Letterhead } from './letterhead.js';
import { SocietyRepository } from './society.repository.js';

/** An Institution as another module needs to know it. */
export interface InstitutionRef {
  id: string;
  societyId: string;
  name: string;
  /** The Institution's code, as receipts and invoices spell it. */
  code: string;
  /** The Institution and its Society are both active: only then may a module add to them. */
  active: boolean;
}

/** An Institution and its Society, by name, for a list that shows both. */
export interface InstitutionName {
  id: string;
  name: string;
  societyId: string;
  societyName: string;
}

/**
 * Which Institution an ID names, for other modules. The `institutions` and
 * `societies` tables stay private to Tenancy (SDD 9.3 rule 1). It reads under
 * the caller's row-level security, so an Institution the caller cannot see is
 * `undefined`.
 */
@Injectable()
export class InstitutionDirectory {
  constructor(
    private readonly institutions: InstitutionRepository,
    private readonly societies: SocietyRepository,
    private readonly masters: MasterReferences,
  ) {}

  async find(tx: Tx, id: string): Promise<InstitutionRef | undefined> {
    const institution = await this.institutions.find(tx, id);
    if (!institution) return undefined;
    const society = await this.societies.find(tx, institution.society_id);
    return {
      id: institution.id,
      societyId: institution.society_id,
      name: institution.name,
      code: institution.code,
      active: institution.status === 1 && society?.status === 1,
    };
  }

  /** The logo, address and phone number of the Institution's profile; `undefined` when the caller cannot see it. */
  async letterhead(tx: Tx, id: string): Promise<Letterhead | undefined> {
    const row = await this.institutions.find(tx, id);
    if (!row) return undefined;
    return {
      logoFileId: row.logo_file_id,
      address: postalAddress({
        line1: row.address_line_1,
        line2: row.address_line_2,
        city: row.city_id === null ? undefined : await this.masters.cityName(tx, row.city_id),
        pincode: row.pincode,
      }),
      phone: printedPhone(row.country_code, row.phone_number, row.telephone),
    };
  }

  /**
   * Each Institution must exist for the caller (404) and, with its Society, be active (422 `REFERENCE_INACTIVE` on
   * the item's `field`): the first problem found, in the order given. One read for all of them.
   */
  async requireActive(tx: Tx, items: readonly { id: string; field: string }[]): Promise<void> {
    const institutions = await this.institutions.refs(
      tx,
      items.map((item) => item.id),
    );
    const societies = await this.societies.refs(tx, [
      ...new Set([...institutions.values()].map((row) => row.society_id)),
    ]);
    for (const { id, field } of items) {
      const found = institutions.get(id);
      if (!found) throw AppException.notFound();
      if (found.status !== 1 || societies.get(found.society_id)?.status !== 1) {
        throw AppException.referenceInactive(field);
      }
    }
  }

  /** The deactivated Institutions among `ids` (an ID the caller cannot see is left out). */
  async inactive(tx: Tx, ids: readonly string[]): Promise<string[]> {
    const found = await this.institutions.refs(tx, ids);
    return [...found.values()].filter((row) => row.status === 0).map((row) => row.id);
  }

  /** Every active Society with its active Institutions, which may be none: what a platform-wide send walks. */
  activeSocieties(tx: Tx): Promise<{ societyId: string; institutionIds: string[] }[]> {
    return this.societies.activeWithInstitutions(tx);
  }

  /**
   * How many Societies, and how many Institutions in them, are active, and the active students of those Institutions:
   * the dashboard's figures. For a Super Admin's transaction only.
   */
  async activeCounts(
    tx: Tx,
  ): Promise<{ societies: number; institutions: number; students: number }> {
    const active = await this.societies.activeWithInstitutions(tx);
    const counts = await this.institutions.headCounts(
      tx,
      active.flatMap((society) => society.institutionIds),
    );
    return {
      societies: await this.societies.countActive(tx),
      institutions: await this.institutions.countActive(tx),
      students: totalHeadCounts([...counts.values()]).activeStudents,
    };
  }

  /** The active students of an Institution, for a platform due's automatic count. For a Super Admin's transaction only. */
  async activeStudents(tx: Tx, institutionId: string): Promise<number> {
    const counts = await this.institutions.headCounts(tx, [institutionId]);
    return counts.get(institutionId)!.activeStudents;
  }

  /** The names of these Institutions and their Societies, by Institution ID; an ID the caller cannot see is left out. */
  async names(tx: Tx, ids: readonly string[]): Promise<Map<string, InstitutionName>> {
    const institutions = await this.institutions.refs(tx, ids);
    const societies = await this.societies.refs(tx, [
      ...new Set([...institutions.values()].map((row) => row.society_id)),
    ]);
    return new Map(
      [...institutions.values()].map((row) => [
        row.id,
        {
          id: row.id,
          name: row.name,
          societyId: row.society_id,
          societyName: societies.get(row.society_id)?.name ?? '',
        },
      ]),
    );
  }
}
