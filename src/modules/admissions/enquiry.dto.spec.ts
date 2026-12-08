import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { describe, expect, it } from 'vitest';
import {
  CreateEnquiryDto,
  FollowUpDto,
  ListEnquiriesQueryDto,
  UpdateEnquiryDto,
} from './enquiry.dto.js';

type Ctor<T extends object> = new () => T;
const fields = async <T extends object>(type: Ctor<T>, value: object) =>
  (await validate(plainToInstance(type, value), { forbidUnknownValues: true, whitelist: false }))
    .map((e) => e.property)
    .toSorted();

const id = '0192f5d1-2c3d-7e4f-9a01-2b3c4d5e6f70';
const quick = {
  institutionId: id,
  studentFirstName: 'Diya',
  classId: id,
  studentPhone: { countryCode: '91', number: '9876501234' },
  email: 'parent@example.com',
};

describe('CreateEnquiryDto', () => {
  it('takes a quick add and a full enquiry', async () => {
    expect(await fields(CreateEnquiryDto, quick)).toEqual([]);
    expect(
      await fields(CreateEnquiryDto, {
        ...quick,
        studentLastName: 'Rao',
        gender: 2,
        dateOfBirth: '2021-03-09',
        fatherName: 'Ravi',
        fatherPhone: '9876500000',
        enquirySource: 9,
        enquirySourceDetail: 'Banner',
        followUpDate: '2026-12-20',
        remarks: 'Call after 5',
        assignedStaffMemberId: id,
      }),
    ).toEqual([]);
  });

  it.each([
    ['studentFirstName', { studentFirstName: '  ' }],
    ['studentFirstName', { studentFirstName: undefined }],
    ['classId', { classId: undefined }],
    ['studentPhone', { studentPhone: undefined }],
    ['email', { email: 'nope' }],
    ['email', { email: undefined }],
    ['institutionId', { institutionId: 'x' }],
    ['gender', { gender: 4 }],
    ['enquirySource', { enquirySource: 10 }],
    ['fatherPhone', { fatherPhone: '12' }],
    ['followUpDate', { followUpDate: '2026-02-30' }],
    ['remarks', { remarks: 'x'.repeat(2001) }],
    ['academicYearId', { academicYearId: null }],
  ])('refuses %s: %j', async (field, change) => {
    expect(await fields(CreateEnquiryDto, { ...quick, ...change })).toContain(field);
  });
});

describe('UpdateEnquiryDto', () => {
  it('wants the version, and takes any part of an edit with null clearing optional fields', async () => {
    expect(await fields(UpdateEnquiryDto, {})).toEqual(['version']);
    expect(await fields(UpdateEnquiryDto, { version: 1 })).toEqual([]);
    expect(
      await fields(UpdateEnquiryDto, {
        version: 2,
        fatherName: null,
        followUpDate: null,
        assignedStaffMemberId: null,
        enquiryStatus: 5,
      }),
    ).toEqual([]);
  });

  it('refuses null for what can never be empty', async () => {
    for (const field of [
      'studentFirstName',
      'classId',
      'studentPhone',
      'email',
      'enquiryStatus',
      'academicYearId',
    ]) {
      expect(await fields(UpdateEnquiryDto, { version: 1, [field]: null })).toContain(field);
    }
  });
});

describe('FollowUpDto', () => {
  it('wants a version and a status of 1 to 7', async () => {
    expect(
      await fields(FollowUpDto, { version: 1, enquiryStatus: 2, followUpDate: '2026-12-20' }),
    ).toEqual([]);
    expect(
      await fields(FollowUpDto, {
        version: 1,
        enquiryStatus: 6,
        followUpDate: null,
        remarks: null,
      }),
    ).toEqual([]);
    expect(await fields(FollowUpDto, { version: 1 })).toEqual(['enquiryStatus']);
    expect(await fields(FollowUpDto, { version: 1, enquiryStatus: 8 })).toEqual(['enquiryStatus']);
    expect(await fields(FollowUpDto, { enquiryStatus: 1 })).toEqual(['version']);
  });
});

describe('ListEnquiriesQueryDto', () => {
  it('converts the statuses, which arrive as strings', async () => {
    const one = plainToInstance(ListEnquiriesQueryDto, { enquiryStatus: '2' });
    expect(one.enquiryStatus).toEqual([2]);
    const many = plainToInstance(ListEnquiriesQueryDto, { enquiryStatus: ['1', '5'] });
    expect(many.enquiryStatus).toEqual([1, 5]);
    expect(await validate(many)).toEqual([]);
    expect(
      (await validate(plainToInstance(ListEnquiriesQueryDto, { enquiryStatus: '9' }))).length,
    ).toBe(1);
  });
});
