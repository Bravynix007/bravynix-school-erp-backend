import {
  authorStamps,
  type AuthorRef,
  type AuthorStamps,
} from '../../common/http/author-stamps.js';
import { ApplyTo } from './fee-structure.rules.js';
import type { CategoryRow, FeeStructureRow, PlanRow } from './fee-structure.repository.js';

/** One category of a structure, as the API shows it (API design 10.17). Money is a decimal string. */
export interface FeeCategoryResource {
  id: string;
  categoryName: string;
  amount: string;
  discountAmount: string;
  displayOrder: number;
}

/** One due date of the plan. */
export interface FeeInstalmentPlanResource {
  instalmentNo: number;
  /** `YYYY-MM-DD`. */
  dueDate: string;
}

/** A fee structure with its categories and plan (FEE-01 to FEE-04). */
export interface FeeStructureResource extends AuthorStamps {
  id: string;
  institutionId: string;
  academicYearId: string;
  classId: string;
  /** `null` for a structure of the whole class. */
  sectionId: string | null;
  /** 1 Whole class, 2 Whole section. */
  applyTo: number;
  /** The categories' amounts less their discounts. */
  totalAmount: string;
  instalmentCount: number;
  categories: FeeCategoryResource[];
  instalments: FeeInstalmentPlanResource[];
  /** The students the structure bills; given when it was just added or changed, otherwise left out. */
  affectedStudentCount?: number;
  status: number;
  version: number;
}

export function feeStructureResource(
  row: FeeStructureRow,
  categories: readonly CategoryRow[],
  plan: readonly PlanRow[],
  people: ReadonlyMap<string, AuthorRef>,
  affectedStudentCount?: number,
): FeeStructureResource {
  return {
    id: row.id,
    institutionId: row.institution_id,
    academicYearId: row.academic_year_id,
    classId: row.class_id,
    sectionId: row.section_id,
    applyTo: row.section_id === null ? ApplyTo.WholeClass : ApplyTo.WholeSection,
    totalAmount: row.total_amount,
    instalmentCount: row.instalment_count,
    categories: categories.map((category) => ({
      id: category.id,
      categoryName: category.category_name,
      amount: category.amount,
      discountAmount: category.discount_amount,
      displayOrder: category.display_order,
    })),
    instalments: plan.map((entry) => ({
      instalmentNo: entry.instalment_no,
      dueDate: entry.due_date,
    })),
    ...(affectedStudentCount === undefined ? {} : { affectedStudentCount }),
    status: row.status,
    version: row.version,
    ...authorStamps(row, people),
  };
}
