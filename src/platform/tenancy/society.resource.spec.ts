import type { SocietyRow } from './society.repository.js';
import { institutionsOf, societyResource, societySummary } from './society.resource.js';

const row = (overrides: Partial<SocietyRow> = {}): SocietyRow => ({
  id: 's1',
  created_at: new Date('2026-10-01T00:00:00.000Z'),
  created_by: 'p1',
  updated_at: new Date('2026-10-02T00:00:00.000Z'),
  updated_by: 'p2',
  version: 3,
  status: 1,
  name: 'Sunrise',
  code: 'SUN',
  description: null,
  email: null,
  country_code: null,
  phone_number: null,
  website: null,
  founded_date: null,
  address_line_1: null,
  address_line_2: null,
  pincode: null,
  logo_file_id: null,
  deletion_status: 0,
  deletion_due_at: null,
  deletion_scheduled_at: null,
  deletion_scheduled_by: null,
  deletion_reminded_at: null,
  purge_started_at: null,
  purge_steps_done: 0,
  purge_counts: {},
  deletion_notice_emails: null,
  deleted_at: null,
  institution_count: 2,
  owners_blocked: false,
  ...overrides,
});

const people = new Map([
  ['p1', { id: 'p1', displayName: 'Asha Rao', roleName: 'Super Admin' }],
  ['p2', { id: 'p2', displayName: 'R. Nair', roleName: 'Super Admin' }],
]);

describe('Society resource (API design 10.4b)', () => {
  it('shows every empty field as null, and the address as three nulls', () => {
    expect(societyResource(row(), people, '0.00', null)).toMatchObject({
      description: null,
      email: null,
      phone: null,
      website: null,
      foundedDate: null,
      address: { line1: null, line2: null, pincode: null },
      blockedSections: [],
      institutionCount: 2,
      outstandingDuesAmount: '0.00',
      logoFileId: null,
      logoUrl: null,
      version: 3,
    });
  });

  it('names the logo file and gives its address', () => {
    expect(
      societyResource(row({ logo_file_id: 'f1' }), people, '0.00', 'https://cdn.test/logo.png'),
    ).toMatchObject({ logoFileId: 'f1', logoUrl: 'https://cdn.test/logo.png' });
  });

  it('puts the phone parts together, and names the blocked section', () => {
    const resource = societyResource(
      row({ country_code: '91', phone_number: '9876543210', owners_blocked: true }),
      people,
      '0.00',
      null,
    );
    expect(resource.phone).toEqual({ countryCode: '91', number: '9876543210' });
    expect(resource.blockedSections).toEqual(['owners']);
  });

  it('summarises a row for the list, with its stamps', () => {
    expect(
      societySummary(row({ owners_blocked: true }), people, '19500.00', 'https://cdn.test/logo', {
        activeStudents: 420,
        activeStaff: 31,
      }),
    ).toEqual({
      id: 's1',
      code: 'SUN',
      name: 'Sunrise',
      status: 1,
      deletionStatus: 0,
      blocked: true,
      institutionCount: 2,
      outstandingDuesAmount: '19500.00',
      logoUrl: 'https://cdn.test/logo',
      activeStudents: 420,
      activeStaff: 31,
      createdBy: people.get('p1'),
      createdAt: '2026-10-01T00:00:00.000Z',
      updatedBy: people.get('p2'),
      updatedAt: '2026-10-02T00:00:00.000Z',
    });
  });

  it('shows a tombstone with its deletion state and when it was deleted', () => {
    const tombstone = row({
      status: 0,
      deletion_status: 3,
      deleted_at: new Date('2027-01-23T21:00:00.000Z'),
    });
    expect(societyResource(tombstone, people, '0.00', null)).toMatchObject({
      status: 0,
      deletionStatus: 3,
      deletedAt: '2027-01-23T21:00:00.000Z',
    });
  });

  it('names the blocked sections of each Institution in the detail', () => {
    const base = { id: 'i', code: 'C', name: 'N', status: 1 };
    expect(
      institutionsOf(
        [
          { ...base, staff_blocked: false, students_blocked: false },
          { ...base, staff_blocked: true, students_blocked: true },
          { ...base, staff_blocked: false, students_blocked: true },
        ],
        new Map([['i', { activeStudents: 1, activeStaff: 1 }]]),
      ).institutions.map((institution) => institution.blockedSections),
    ).toEqual([[], ['staff', 'students'], ['students']]);
  });

  it('gives each Institution its own people, and totals the active Institutions only', () => {
    const base = { code: 'C', name: 'N', staff_blocked: false, students_blocked: false };
    const detail = institutionsOf(
      [
        { ...base, id: 'a', status: 1 },
        { ...base, id: 'b', status: 1 },
        { ...base, id: 'closed', status: 0 },
      ],
      new Map([
        ['a', { activeStudents: 200, activeStaff: 12 }],
        ['b', { activeStudents: 80, activeStaff: 7 }],
        ['closed', { activeStudents: 50, activeStaff: 4 }],
      ]),
    );
    expect(detail).toMatchObject({
      activeStudents: 280,
      activeStaff: 19,
      institutions: [
        { id: 'a', activeStudents: 200, activeStaff: 12 },
        { id: 'b', activeStudents: 80, activeStaff: 7 },
        { id: 'closed', activeStudents: 50, activeStaff: 4 },
      ],
    });
  });
});
