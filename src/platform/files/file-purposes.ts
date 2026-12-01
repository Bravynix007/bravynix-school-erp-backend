import { RoleCode } from '../../common/auth/roles.js';

/** The largest file anyone may upload (PRD 11.2, API design 15.4). */
export const MAX_FILE_BYTES = 5_242_880;

export const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const;
const DOCUMENT_TYPES = [...IMAGE_TYPES, 'application/pdf'] as const;

/** The purposes the People module uses (DDD 16.2). The others join when the module that owns them is built. */
export const FilePurpose = {
  StudentPhoto: 3,
  StaffPhoto: 4,
  StudentDocument: 5,
  StaffDocument: 6,
  PaymentProof: 7,
  EventImage: 10,
  ImportCsv: 12,
} as const;
export type FilePurpose = (typeof FilePurpose)[keyof typeof FilePurpose];

export interface PurposeRule {
  /** Content types the purpose accepts; the first bytes of the file must match the declared one. */
  contentTypes: readonly string[];
  /** Roles that may ask to upload (API design 15.2). */
  uploadRoles: readonly RoleCode[];
  /** A link to the file is written to the audit log (API design 15.2). */
  auditedDownload: boolean;
  /** The name the uploader gave is kept: documents and imports show it, photos do not (DDD 9.12). */
  keepsName: boolean;
  /** The file is meant to be seen by anyone: it sits in the public bucket and has an address (DDD 16.1, 16.2). */
  isPublic: boolean;
  /** Days an import is kept before the sweep removes it; none for the rest. */
  keepDays: number | null;
}

const ADMINS = [RoleCode.SocietyOwner, RoleCode.InstitutionAdmin];

/** Who may upload what, which types are allowed and which links are audited (API design 15.2). */
export const PURPOSES: Readonly<Record<FilePurpose, PurposeRule>> = {
  [FilePurpose.StudentPhoto]: {
    contentTypes: IMAGE_TYPES,
    uploadRoles: ADMINS,
    auditedDownload: false,
    keepsName: false,
    isPublic: false,
    keepDays: null,
  },
  [FilePurpose.StaffPhoto]: {
    contentTypes: IMAGE_TYPES,
    // The staff member uploads their own photo too; STF-16 links it only to their own record.
    uploadRoles: [...ADMINS, RoleCode.TeacherStaff],
    auditedDownload: false,
    keepsName: false,
    isPublic: false,
    keepDays: null,
  },
  [FilePurpose.StudentDocument]: {
    contentTypes: DOCUMENT_TYPES,
    uploadRoles: ADMINS,
    auditedDownload: true,
    keepsName: true,
    isPublic: false,
    keepDays: null,
  },
  [FilePurpose.StaffDocument]: {
    contentTypes: DOCUMENT_TYPES,
    uploadRoles: ADMINS,
    auditedDownload: true,
    keepsName: true,
    isPublic: false,
    keepDays: null,
  },
  [FilePurpose.PaymentProof]: {
    contentTypes: DOCUMENT_TYPES,
    uploadRoles: ADMINS,
    auditedDownload: true,
    keepsName: false,
    isPublic: false,
    keepDays: null,
  },
  [FilePurpose.EventImage]: {
    contentTypes: IMAGE_TYPES,
    uploadRoles: ADMINS,
    auditedDownload: false,
    keepsName: false,
    isPublic: true,
    keepDays: null,
  },
  [FilePurpose.ImportCsv]: {
    contentTypes: ['text/csv'],
    uploadRoles: ADMINS,
    auditedDownload: true,
    keepsName: true,
    isPublic: false,
    keepDays: 7,
  },
};

export const PURPOSE_CODES = Object.keys(PURPOSES).map(Number) as FilePurpose[];

/** Where a file lives (DDD 16.1): documents and photos of people are private; logos, event images and banners are public. */
export const PRIVATE_BUCKET = 1;
export const PUBLIC_BUCKET = 2;
