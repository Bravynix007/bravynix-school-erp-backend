import { RoleCode } from '../../common/auth/roles.js';
import {
  FilePurpose,
  IMAGE_TYPES,
  MAX_FILE_BYTES,
  PURPOSE_CODES,
  PURPOSES,
  TICKET_SECONDS,
  UPLOAD_PURPOSE_CODES,
  keepUntil,
} from './file-purposes.js';

const ADMINS = [RoleCode.SocietyOwner, RoleCode.InstitutionAdmin];

describe('the purposes of a file (API design 15.2, DDD 16.2)', () => {
  it('registers exactly the purposes the modules built so far use', () => {
    expect(PURPOSE_CODES.toSorted((a, b) => a - b)).toEqual([
      1, 2, 3, 4, 5, 6, 7, 8, 10, 11, 12, 13, 15, 16,
    ]);
  });

  it.each([
    ['student photo', FilePurpose.StudentPhoto, [...IMAGE_TYPES], false, false, null],
    ['staff photo', FilePurpose.StaffPhoto, [...IMAGE_TYPES], false, false, null],
    [
      'student document',
      FilePurpose.StudentDocument,
      [...IMAGE_TYPES, 'application/pdf'],
      true,
      true,
      null,
    ],
    [
      'staff document',
      FilePurpose.StaffDocument,
      [...IMAGE_TYPES, 'application/pdf'],
      true,
      true,
      null,
    ],
    [
      'payment proof',
      FilePurpose.PaymentProof,
      [...IMAGE_TYPES, 'application/pdf'],
      true,
      false,
      null,
    ],
    ['event image', FilePurpose.EventImage, [...IMAGE_TYPES], false, false, null],
    ['ad banner', FilePurpose.AdBanner, [...IMAGE_TYPES], false, false, null],
    ['import CSV', FilePurpose.ImportCsv, ['text/csv'], true, true, 7],
  ])(
    '%s: types, who uploads, whether its link is audited, whether its name is kept, how long it is kept',
    (_name, purpose, types, audited, keepsName, days) => {
      expect(PURPOSES[purpose]).toEqual({
        contentTypes: types,
        // The staff member uploads their own photo (API design 15.2).
        uploadRoles:
          purpose === FilePurpose.StaffPhoto ? [...ADMINS, RoleCode.TeacherStaff] : ADMINS,
        auditedDownload: audited,
        keepsName,
        isPublic: purpose === FilePurpose.EventImage || purpose === FilePurpose.AdBanner,
        keepDays: days,
        openedByFil03: true,
      });
    },
  );

  it('the receipt PDF is made by the worker: private, a PDF, with a name, and nobody uploads it', () => {
    expect(PURPOSES[FilePurpose.FeeReceiptPdf]).toEqual({
      contentTypes: ['application/pdf'],
      uploadRoles: [],
      auditedDownload: false,
      keepsName: true,
      isPublic: false,
      keepDays: null,
      openedByFil03: true,
    });
    expect(UPLOAD_PURPOSE_CODES).not.toContain(FilePurpose.FeeReceiptPdf);
    expect(UPLOAD_PURPOSE_CODES.toSorted((a, b) => a - b)).toEqual([
      1, 2, 3, 4, 5, 6, 7, 10, 11, 12, 15,
    ]);
  });

  it('the full Institution export is made by the worker: a private ZIP, kept 7 days, its links audited and never from FIL-03', () => {
    expect(PURPOSES[FilePurpose.ExportCsv]).toEqual({
      contentTypes: ['application/zip'],
      uploadRoles: [],
      auditedDownload: true,
      keepsName: true,
      isPublic: false,
      keepDays: 7,
      openedByFil03: false,
    });
    expect(UPLOAD_PURPOSE_CODES).not.toContain(FilePurpose.ExportCsv);
    expect(PURPOSE_CODES.filter((code) => !PURPOSES[code].openedByFil03)).toEqual([
      FilePurpose.ExportCsv,
      FilePurpose.PlatformPaymentProof,
      FilePurpose.PlatformReceiptPdf,
    ]);
  });

  it('the proof of a platform payment is Super Admin’s alone: a private picture or PDF, never from FIL-03', () => {
    expect(PURPOSES[FilePurpose.PlatformPaymentProof]).toEqual({
      contentTypes: [...IMAGE_TYPES, 'application/pdf'],
      uploadRoles: [RoleCode.SuperAdmin],
      auditedDownload: true,
      keepsName: false,
      isPublic: false,
      keepDays: null,
      openedByFil03: false,
    });
  });

  it('the receipt of a platform due is drawn by the server: a PDF kept a day, never from FIL-03', () => {
    expect(PURPOSES[FilePurpose.PlatformReceiptPdf]).toEqual({
      contentTypes: ['application/pdf'],
      uploadRoles: [],
      auditedDownload: false,
      keepsName: true,
      isPublic: false,
      keepDays: 1,
      openedByFil03: false,
    });
    expect(UPLOAD_PURPOSE_CODES).not.toContain(FilePurpose.PlatformReceiptPdf);
  });

  it('a Ready file is due for the sweep after the days its purpose is kept, or never', () => {
    const readyAt = new Date('2026-12-23T05:00:00.000Z');
    expect(keepUntil(FilePurpose.ExportCsv, readyAt)).toEqual(new Date('2026-12-30T05:00:00.000Z'));
    expect(keepUntil(FilePurpose.ImportCsv, readyAt)).toEqual(new Date('2026-12-30T05:00:00.000Z'));
    expect(keepUntil(FilePurpose.FeeReceiptPdf, readyAt)).toBeNull();
  });

  it('a download link lasts five minutes', () => {
    expect(TICKET_SECONDS).toBe(300);
  });

  it('keeps only the logos, the event image and the banner public (DDD 16.1)', () => {
    const publicPurposes = PURPOSE_CODES.filter((code) => PURPOSES[code].isPublic);
    expect(publicPurposes).toEqual([
      FilePurpose.SocietyLogo,
      FilePurpose.InstitutionLogo,
      FilePurpose.EventImage,
      FilePurpose.AdBanner,
    ]);
  });

  it('lets only Super Admin upload a Society logo, and the admins an Institution logo, as images', () => {
    expect(PURPOSES[FilePurpose.SocietyLogo]).toMatchObject({
      contentTypes: ['image/jpeg', 'image/png', 'image/webp'],
      uploadRoles: [RoleCode.SuperAdmin],
      auditedDownload: false,
      keepsName: false,
    });
    expect(PURPOSES[FilePurpose.InstitutionLogo]).toMatchObject({
      contentTypes: ['image/jpeg', 'image/png', 'image/webp'],
      uploadRoles: [RoleCode.SocietyOwner, RoleCode.InstitutionAdmin],
      auditedDownload: false,
      keepsName: false,
    });
  });

  it('is limited to 5 MB', () => {
    expect(MAX_FILE_BYTES).toBe(5 * 1024 * 1024);
  });
});
