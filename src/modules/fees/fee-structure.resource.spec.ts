import type { CategoryRow, FeeStructureRow, PlanRow } from './fee-structure.repository.js';
import { feeStructureResource } from './fee-structure.resource.js';

const stamps = {
  created_at: new Date('2026-12-01T04:00:00.000Z'),
  created_by: null,
  updated_at: new Date('2026-12-02T04:00:00.000Z'),
  updated_by: null,
};
const row: FeeStructureRow = {
  ...stamps,
  id: 'structure-1',
  version: 2,
  status: 1,
  society_id: 'society-1',
  institution_id: 'inst-1',
  academic_year_id: 'year-1',
  class_id: 'class-1',
  section_id: null,
  total_amount: '40000.00',
  instalment_count: 2,
};
const categories: CategoryRow[] = [
  {
    ...stamps,
    id: 'category-1',
    version: 1,
    status: 1,
    society_id: 'society-1',
    institution_id: 'inst-1',
    fee_structure_id: 'structure-1',
    category_name: 'Tuition',
    amount: '30000.00',
    discount_amount: '2000.00',
    display_order: 0,
  },
];
const plan: PlanRow[] = [
  {
    ...stamps,
    fee_structure_id: 'structure-1',
    instalment_no: 1,
    society_id: 'society-1',
    institution_id: 'inst-1',
    due_date: '2026-06-15',
  },
];

describe('feeStructureResource', () => {
  it('shows a class structure with its money as written, its categories and its plan', () => {
    expect(feeStructureResource(row, categories, plan, new Map())).toMatchObject({
      id: 'structure-1',
      institutionId: 'inst-1',
      academicYearId: 'year-1',
      classId: 'class-1',
      sectionId: null,
      applyTo: 1,
      totalAmount: '40000.00',
      instalmentCount: 2,
      categories: [
        {
          id: 'category-1',
          categoryName: 'Tuition',
          amount: '30000.00',
          discountAmount: '2000.00',
          displayOrder: 0,
        },
      ],
      instalments: [{ instalmentNo: 1, dueDate: '2026-06-15' }],
      status: 1,
      version: 2,
      createdAt: '2026-12-01T04:00:00.000Z',
    });
  });

  it('leaves out the number of students unless it is given, and shows a section structure as one', () => {
    expect(feeStructureResource(row, categories, plan, new Map())).not.toHaveProperty(
      'affectedStudentCount',
    );
    expect(
      feeStructureResource({ ...row, section_id: 'section-1' }, categories, plan, new Map(), 0),
    ).toMatchObject({ applyTo: 2, sectionId: 'section-1', affectedStudentCount: 0 });
  });
});
