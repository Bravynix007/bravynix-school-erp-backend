import type { AuditValues } from '../../platform/audit/index.js';
import type { CategoryRow, FeeStructureRow, PlanRow } from './fee-structure.repository.js';

/** What the audit log keeps of a fee structure: where it applies, what it bills and when it falls due. */
export function feeStructureAuditView(
  row: FeeStructureRow,
  categories: readonly CategoryRow[],
  plan: readonly PlanRow[],
): AuditValues {
  return {
    academic_year_id: row.academic_year_id,
    class_id: row.class_id,
    section_id: row.section_id,
    total_amount: row.total_amount,
    instalment_count: row.instalment_count,
    categories: categories.map((category) => ({
      name: category.category_name,
      amount: category.amount,
      discount: category.discount_amount,
    })),
    instalments: plan.map((entry) => ({ no: entry.instalment_no, due_date: entry.due_date })),
    status: row.status,
  };
}
