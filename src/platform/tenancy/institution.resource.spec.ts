import type { InstitutionListRow, InstitutionRow } from './institution.repository.js';
import {
  institutionOption,
  institutionResource,
  institutionSummary,
  platformInstitution,
} from './institution.resource.js';

const row = (overrides: Partial<InstitutionRow> = {}): InstitutionRow => ({
  id: 'i1',
  created_at: new Date('2026-10-01T00:00:00.000Z'),
  created_by: 'p1',
  updated_at: new Date('2026-10-02T00:00:00.000Z'),
  updated_by: 'p2',
  version: 4,
  status: 1,
  society_id: 's1',
  society_name: 'Sunrise',
  society_status: 1,
  name: 'Green Valley',
  code: 'GVS',
  place: null,
  board_code: null,
  affiliation_number: null,
  gstin: null,
  email: null,
  country_code: null,
  phone_number: null,
  telephone: null,
  address_line_1: '12 Lake Road',
  address_line_2: null,
  pincode: null,
  country_id: null,
  state_id: null,
  city_id: null,
  latitude: null,
  longitude: null,
  logo_file_id: null,
  deleted_at: null,
  ...overrides,
});

const listRow = (overrides: Partial<InstitutionListRow> = {}): InstitutionListRow => ({
  ...row(),
  staff_blocked: false,
  students_blocked: false,
  ...overrides,
});

const people = new Map([
  ['p1', { id: 'p1', displayName: 'Asha Rao', roleName: 'Society Owner' }],
  ['p2', { id: 'p2', displayName: 'R. Nair', roleName: 'Super Admin' }],
]);

const counts = { activeStudents: 40, activeStaff: 5 };

describe('Institution resource (API design 10.4c)', () => {
  it('shows every empty field as null; the first address line is always there', () => {
    expect(institutionResource(row(), people, null)).toMatchObject({
      place: null,
      boardCode: null,
      affiliationNumber: null,
      gstin: null,
      email: null,
      phone: null,
      telephone: null,
      address: { line1: '12 Lake Road', line2: null, pincode: null },
      location: null,
      societyId: 's1',
      version: 4,
    });
  });

  it('shows the phone and the location as numbers', () => {
    const resource = institutionResource(
      row({
        country_code: '91',
        phone_number: '9876543210',
        latitude: '12.971599',
        longitude: '-77.500000',
      }),
      people,
      null,
    );
    expect(resource.phone).toEqual({ countryCode: '91', number: '9876543210' });
    expect(resource.location).toEqual({ latitude: 12.971599, longitude: -77.5 });
  });

  it('shows a half-set location or phone as null', () => {
    const resource = institutionResource(
      row({ latitude: '1.000000', country_code: '91' }),
      people,
      null,
    );
    expect(resource.location).toBeNull();
    expect(resource.phone).toBeNull();
  });

  it('gives the switcher an option and the platform list a summary, both with stamps', () => {
    expect(institutionOption(row(), people, null)).toEqual({
      id: 'i1',
      code: 'GVS',
      name: 'Green Valley',
      place: null,
      boardCode: null,
      logoUrl: null,
      createdBy: people.get('p1'),
      createdAt: '2026-10-01T00:00:00.000Z',
      updatedBy: people.get('p2'),
      updatedAt: '2026-10-02T00:00:00.000Z',
    });
    expect(institutionSummary(listRow(), people, null, counts)).toMatchObject({
      societyId: 's1',
      societyName: 'Sunrise',
      status: 1,
      blockedSections: [],
      activeStudents: 40,
      activeStaff: 5,
    });
    expect(
      institutionSummary(
        listRow({ staff_blocked: true, students_blocked: true }),
        people,
        null,
        counts,
      ).blockedSections,
    ).toEqual(['staff', 'students']);
    expect(
      institutionSummary(listRow({ students_blocked: true }), people, null, counts).blockedSections,
    ).toEqual(['students']);
  });

  it('gives Super Admin the whole resource with the Society’s name and the blocked sections', () => {
    const offered = [{ id: 'c1', code: 'LOWER_PRIMARY', name: 'Lower Primary' }];
    expect(
      platformInstitution(listRow({ staff_blocked: true }), people, offered, null, counts),
    ).toMatchObject({
      id: 'i1',
      societyId: 's1',
      societyName: 'Sunrise',
      societyStatus: 1,
      address: { line1: '12 Lake Road', line2: null, pincode: null },
      version: 4,
      classesOffered: offered,
      blockedSections: ['staff'],
      activeStudents: 40,
      activeStaff: 5,
    });
  });

  it('names the logo file and gives its address, or null for both while there is none', () => {
    const url = 'https://cdn.test/logo.png';
    expect(institutionResource(row({ logo_file_id: 'f1' }), people, url)).toMatchObject({
      logoFileId: 'f1',
      logoUrl: url,
    });
    expect(institutionResource(row(), people, null)).toMatchObject({
      logoFileId: null,
      logoUrl: null,
    });
    expect(institutionOption(row({ logo_file_id: 'f1' }), people, url).logoUrl).toBe(url);
    expect(institutionSummary(listRow(), people, url, counts).logoUrl).toBe(url);
    expect(
      platformInstitution(listRow({ logo_file_id: 'f1' }), people, [], url, counts),
    ).toMatchObject({
      logoFileId: 'f1',
      logoUrl: url,
    });
  });
});
