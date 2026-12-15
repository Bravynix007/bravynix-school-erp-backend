import type { Tx } from '../database/index.js';

/** Whose logo a file is: a Society's (no Institution) or an Institution's of that Society. */
export interface LogoOwner {
  societyId: string;
  institutionId: string | null;
}

/**
 * The logos of Societies and Institutions (DDD 16.2, purposes 1 and 2) are public files that the Files module keeps.
 * Files depends on Tenancy for the caller's scope, so Tenancy asks Files through this, which Files provides (SDD 9.3
 * rule 2), as People provides `ChildContexts`.
 */
export abstract class LogoFiles {
  /**
   * The file can be the logo of `owner`: a Ready, unexpired file of the logo purpose of that Society or Institution
   * (400 `INVALID_VALUE` on `field` otherwise), which the caller can see (404 otherwise).
   */
  abstract requireLogo(tx: Tx, fileId: string, owner: LogoOwner, field: string): Promise<void>;

  /**
   * The public address of the logo of each Society or Institution among `ownerIds`, by its ID. One with no logo, or
   * whose logo is no longer Ready, is left out. A logo is meant to be seen by anyone, so this reads past the caller's
   * row-level security (a parent's request cannot read `institutions`) and answers only addresses.
   */
  abstract logoUrls(tx: Tx, ownerIds: readonly string[]): Promise<ReadonlyMap<string, string>>;
}
