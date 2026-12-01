import { feeStructureAuditView } from './fee-structure.audit.js';
import type { CategoryRow, FeeStructureRow, PlanRow } from './fee-structure.repository.js';

describe('feeStructureAuditView', () => {
  it('keeps where the structure applies, what it bills and when it falls due', () => {
    const row = {
      academic_year_id: 'year-1',
      class_id: 'class-1',
      section_id: null,
      total_amount: '40000.00',
      instalment_count: 2,
      status: 1,
    } as FeeStructureRow;
    const categories = [
      { category_name: 'Tuition', amount: '30000.00', discount_amount: '2000.00' },
    ] as CategoryRow[];
    const plan = [{ instalment_no: 1, due_date: '2026-06-15' }] as PlanRow[];
    expect(feeStructureAuditView(row, categories, plan)).toEqual({
      academic_year_id: 'year-1',
      class_id: 'class-1',
      section_id: null,
      total_amount: '40000.00',
      instalment_count: 2,
      categories: [{ name: 'Tuition', amount: '30000.00', discount: '2000.00' }],
      instalments: [{ no: 1, due_date: '2026-06-15' }],
      status: 1,
    });
  });
});
