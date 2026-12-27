import { RoleCode } from '../../common/auth/roles.js';

/** The largest file anyone may upload (PRD 11.2, API design 15.4). */
export const MAX_FILE_BYTES = 5_242_880;

export const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const;
const DOCUMENT_TYPES = [...IMAGE_TYPES, 'application/pdf'] as const;

/** The purposes that are built (DDD 16.2). The others join when the module that owns them is built. */
export const FilePurpose = {
  SocietyLogo: 1,
  InstitutionLogo: 2,
  StudentPhoto: 3,
  StaffPhoto: 4,
  StudentDocument: 5,
  StaffDocument: 6,
  PaymentProof: 7,
  FeeReceiptPdf: 8,
  EventImage: 10,
  AdBanner: 11,
  ImportCsv: 12,
  /** The full Institution export: one ZIP of CSV files, made by the worker (PLT-38). */
  ExportCsv: 13,
  /**
   * The proof that an Institution paid BravyNix a due (PLT-65): a screenshot or a PDF, Super Admin's to upload, which
   * the Society's Owners open only once it is shown to them (BIL-05).
   */
  PlatformPaymentProof: 15,
  /** BravyNix's receipt for a paid due, drawn when it is asked for (BIL-04, PLT-72). */
  PlatformReceiptPdf: 16,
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
  /** Days an import or an export is kept before the sweep removes it; none for the rest. */
  keepDays: number | null;
  /**
   * FIL-03 may hand out a link to it. An export and the proof of a platform payment are Super Admin's alone: their
   * links come from PLT-52 and PLT-67, never from FIL-03, which an Owner or Admin of that Institution could call.
   */
  openedByFil03: boolean;
}

const ADMINS = [RoleCode.SocietyOwner, RoleCode.InstitutionAdmin];

/** Who may upload what, which types are allowed and which links are audited (API design 15.2). */
export const PURPOSES: Readonly<Record<FilePurpose, PurposeRule>> = {
  // Set by PLT-48 from the console. A Society Owner has no screen that sets it, so only Super Admin uploads one.
  [FilePurpose.SocietyLogo]: {
    contentTypes: IMAGE_TYPES,
    uploadRoles: [RoleCode.SuperAdmin],
    auditedDownload: false,
    keepsName: false,
    isPublic: true,
    keepDays: null,
    openedByFil03: true,
  },
  // Set by INS-11, which the Owner and the Institution's Admins may call.
  [FilePurpose.InstitutionLogo]: {
    contentTypes: IMAGE_TYPES,
    uploadRoles: ADMINS,
    auditedDownload: false,
    keepsName: false,
    isPublic: true,
    keepDays: null,
    openedByFil03: true,
  },
  [FilePurpose.StudentPhoto]: {
    contentTypes: IMAGE_TYPES,
    uploadRoles: ADMINS,
    auditedDownload: false,
    keepsName: false,
    isPublic: false,
    keepDays: null,
    openedByFil03: true,
  },
  [FilePurpose.StaffPhoto]: {
    contentTypes: IMAGE_TYPES,
    // The staff member uploads their own photo too; STF-16 links it only to their own record.
    uploadRoles: [...ADMINS, RoleCode.TeacherStaff],
    auditedDownload: false,
    keepsName: false,
    isPublic: false,
    keepDays: null,
    openedByFil03: true,
  },
  [FilePurpose.StudentDocument]: {
    contentTypes: DOCUMENT_TYPES,
    uploadRoles: ADMINS,
    auditedDownload: true,
    keepsName: true,
    isPublic: false,
    keepDays: null,
    openedByFil03: true,
  },
  [FilePurpose.StaffDocument]: {
    contentTypes: DOCUMENT_TYPES,
    uploadRoles: ADMINS,
    auditedDownload: true,
    keepsName: true,
    isPublic: false,
    keepDays: null,
    openedByFil03: true,
  },
  [FilePurpose.PaymentProof]: {
    contentTypes: DOCUMENT_TYPES,
    uploadRoles: ADMINS,
    auditedDownload: true,
    keepsName: false,
    isPublic: false,
    keepDays: null,
    openedByFil03: true,
  },
  // Made by the worker from a frozen receipt (DDD 16.2): nobody uploads it, and it is read through FEE-15.
  [FilePurpose.FeeReceiptPdf]: {
    contentTypes: ['application/pdf'],
    uploadRoles: [],
    auditedDownload: false,
    keepsName: true,
    isPublic: false,
    keepDays: null,
    openedByFil03: true,
  },
  [FilePurpose.EventImage]: {
    contentTypes: IMAGE_TYPES,
    uploadRoles: ADMINS,
    auditedDownload: false,
    keepsName: false,
    isPublic: true,
    keepDays: null,
    openedByFil03: true,
  },
  [FilePurpose.AdBanner]: {
    contentTypes: IMAGE_TYPES,
    uploadRoles: ADMINS,
    auditedDownload: false,
    keepsName: false,
    isPublic: true,
    keepDays: null,
    openedByFil03: true,
  },
  [FilePurpose.ImportCsv]: {
    contentTypes: ['text/csv'],
    uploadRoles: ADMINS,
    auditedDownload: true,
    keepsName: true,
    isPublic: false,
    keepDays: 7,
    openedByFil03: true,
  },
  // Made by the worker for PLT-38 (DDD 16.2): private, kept 7 days, read only through PLT-52, every link audited.
  [FilePurpose.ExportCsv]: {
    contentTypes: ['application/zip'],
    uploadRoles: [],
    auditedDownload: true,
    keepsName: true,
    isPublic: false,
    keepDays: 7,
    openedByFil03: false,
  },
  [FilePurpose.PlatformPaymentProof]: {
    contentTypes: DOCUMENT_TYPES,
    uploadRoles: [RoleCode.SuperAdmin],
    auditedDownload: true,
    keepsName: false,
    isPublic: false,
    keepDays: null,
    openedByFil03: false,
  },
  // Drawn by the server each time it is asked for, so it shows the due as it is now; the sweep takes it a day later.
  [FilePurpose.PlatformReceiptPdf]: {
    contentTypes: ['application/pdf'],
    uploadRoles: [],
    auditedDownload: false,
    keepsName: true,
    isPublic: false,
    keepDays: 1,
    openedByFil03: false,
  },
};

export const PURPOSE_CODES = Object.keys(PURPOSES).map(Number) as FilePurpose[];

/** The purposes a person may ask to upload for; the rest are made by the system. */
export const UPLOAD_PURPOSE_CODES = PURPOSE_CODES.filter(
  (code) => PURPOSES[code].uploadRoles.length > 0,
);

const DAY_MS = 86_400_000;

/** When a Ready file of the purpose is due for the sweep: `keepDays` after `readyAt`, or never (null). */
export function keepUntil(purpose: FilePurpose, readyAt: Date): Date | null {
  const days = PURPOSES[purpose]?.keepDays ?? null;
  return days === null ? null : new Date(readyAt.getTime() + days * DAY_MS);
}

/** How long a download link and an upload ticket last (API design 15.1, 15.3). */
export const TICKET_SECONDS = 300;

/** Where a file lives (DDD 16.1): documents and photos of people are private; logos, event images and banners are public. */
export const PRIVATE_BUCKET = 1;
export const PUBLIC_BUCKET = 2;
