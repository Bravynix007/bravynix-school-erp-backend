import type { TenantContext, Tx } from '../../platform/database/index.js';
import type { InstitutionContext } from '../../platform/tenancy/index.js';
import type { ImportRunRow } from './import.repository.js';
import type { RowProblem } from './import.rules.js';

/** A value only one row of a file may hold, such as a roll number in its section. */
export interface UniqueValue {
  column: string;
  key: string;
  /** What to do when a later row repeats it. */
  fix: string;
}

/**
 * A row that passes every rule that needs no save of its own, or everything that is wrong with it. Both say which of
 * their values no other row may hold, taken from the cells that are right.
 */
export type CheckedRow<Item> = ({ item: Item } | { problems: RowProblem[] }) & {
  uniques: UniqueValue[];
};

/** What a saved row leaves to do once its batch has committed. */
export interface SavedRow {
  welcome: () => void;
  /** A section now holds more students than its capacity (PRD 7.3). */
  overCapacity: boolean;
}

/** The rows of one batch, checked and saved in its transaction with what was read for them there. */
export interface ImportBatch<Item> {
  check(cells: readonly string[]): CheckedRow<Item>;
  /** Takes the locks the batch needs, in a fixed order, before its first row is saved. */
  hold(items: readonly Item[]): Promise<void>;
  /** Adds what the row stands for; what it cannot add is thrown, and `ImportKind.refusal` words it. */
  save(item: Item): Promise<SavedRow>;
}

export interface ImportScope {
  context: InstitutionContext;
  /** What the run's transactions reach (`ImportKind.tenantOf`). */
  tenant: TenantContext;
  run: ImportRunRow;
  /** The person who started the import, and the role they did it in. */
  by: string;
  roleCode: number;
}

/** One kind of file the import takes (API design 10.8): its columns, its sample and how its rows are added. */
export interface ImportKind<Item = unknown> {
  readonly header: readonly string[];
  /** The sample file: the header and a few rows that show how one reads. */
  sample(): string;
  /** What the run's transactions reach: the Institution's own tenant, or more when a row may need it. */
  tenantOf(context: InstitutionContext, roleCode: number): Promise<TenantContext>;
  batch(tx: Tx, scope: ImportScope): Promise<ImportBatch<Item>>;
  /**
   * Why a row that passed its own rules could not be saved; `null` for a fault that is not the row's (the database was
   * lost), which stops the batch and lets the job try again.
   */
  refusal(error: unknown): RowProblem | null;
}
