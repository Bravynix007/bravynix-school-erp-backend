import { png } from '../../../test/support/images.js';
import type { Principal } from '../../common/auth/access-token-verifier.js';
import type { Clock } from '../../common/time/clock.js';
import type { AuditService } from '../../platform/audit/index.js';
import type { DatabaseService, Tx } from '../../platform/database/index.js';
import type { FileDirectory } from '../../platform/files/index.js';
import type {
  InstitutionDirectory,
  Letterhead,
  ScopeService,
} from '../../platform/tenancy/index.js';
import type { AcademicYearDirectory } from '../academic-setup/index.js';
import type {
  FeeReceiptSettingsRepository,
  FeeReceiptSettingsRow,
} from './fee-receipt-settings.repository.js';
import { FeeReceiptSettingsService } from './fee-receipt-settings.service.js';

const tx = {} as Tx;
const principal = { personId: 'admin-1' } as Principal;

const profile: Letterhead = {
  logoFileId: 'logo-1',
  address: '12 Temple Road, Bengaluru 560041',
  phone: '+91 00000 00000',
};

const choices = {
  showLogo: true,
  showAddress: true,
  address: null,
  showPhone: false,
  phone: '080 0000 0000',
};

const stored = {
  id: 'set-1',
  version: 3,
  show_logo: true,
  show_address: true,
  address: null,
  show_phone: false,
  phone: '080 0000 0000',
} as FeeReceiptSettingsRow;

interface Options {
  row?: FeeReceiptSettingsRow;
  profile?: Letterhead;
  logo?: Buffer | null;
  year?: { id: string; startDate: string; endDate: string };
  /** Another request saved the first row between the read and the insert. */
  raced?: boolean;
  /** The store does not answer. */
  storeDown?: boolean;
}

function build(options: Options = {}) {
  const find = vi.fn<FeeReceiptSettingsRepository['find']>().mockResolvedValue(options.row);
  const insert = vi.fn<FeeReceiptSettingsRepository['insert']>((_tx, values) =>
    Promise.resolve(
      options.raced ? undefined : ({ ...values, id: 'set-1', version: 1 } as FeeReceiptSettingsRow),
    ),
  );
  const update = vi.fn<FeeReceiptSettingsRepository['update']>((_tx, id, changes) =>
    Promise.resolve({ ...options.row!, ...changes, id, version: 4 } as FeeReceiptSettingsRow),
  );
  const requireInstitution = vi.fn<ScopeService['requireInstitution']>().mockResolvedValue({
    societyId: 'soc',
    institutionId: 'inst',
    tenant: { societyId: 'soc' },
  } as never);
  let open = false;
  const keyOf = vi.fn<FileDirectory['keyOf']>((_tx, id) =>
    Promise.resolve(id === null ? null : `key-${id}`),
  );
  /** Each key read, and whether a transaction was open while the store answered. */
  const reads: { key: string; open: boolean }[] = [];
  const read = vi.fn<FileDirectory['read']>((key) => {
    if (key === null) return Promise.resolve(null);
    reads.push({ key, open });
    if (options.storeDown) return Promise.reject(new Error('the store did not answer'));
    return Promise.resolve('logo' in options ? options.logo! : png());
  });
  const audit = { record: vi.fn<AuditService['record']>().mockResolvedValue('audit-1') };
  const service = new FeeReceiptSettingsService(
    {
      transaction: async (_tenant: unknown, work: (held: Tx) => unknown) => {
        open = true;
        try {
          return await work(tx);
        } finally {
          open = false;
        }
      },
    } as unknown as DatabaseService,
    { requireInstitution } as unknown as ScopeService,
    { find, insert, update } as unknown as FeeReceiptSettingsRepository,
    {
      find: () => Promise.resolve({ id: 'inst', name: 'Green Valley', code: 'GVS' }),
      letterhead: () => Promise.resolve(options.profile ?? profile),
    } as unknown as InstitutionDirectory,
    {
      keyOf,
      read,
      publicUrls: () => Promise.resolve(new Map([['logo-1', 'https://files.test/logo-1']])),
    } as unknown as FileDirectory,
    { overlapping: () => Promise.resolve(options.year) } as unknown as AcademicYearDirectory,
    audit as unknown as AuditService,
    { todayIst: () => '2026-12-26' } as unknown as Clock,
  );
  return { service, find, insert, update, requireInstitution, keyOf, reads, audit };
}

describe('FeeReceiptSettingsService.find', () => {
  it('shows nothing chosen until the school saves, with what its profile holds', async () => {
    const t = build();
    await expect(t.service.find(principal, 'inst')).resolves.toEqual({
      version: 0,
      showLogo: false,
      showAddress: false,
      address: null,
      showPhone: false,
      phone: null,
      profile: {
        address: profile.address,
        phone: profile.phone,
        logoUrl: 'https://files.test/logo-1',
        logoPrintable: true,
      },
    });
    expect(t.requireInstitution).toHaveBeenCalledWith(principal, 'inst');
  });

  it('reads the logo from the store with no transaction open', async () => {
    const t = build();
    await t.service.find(principal, 'inst');
    expect(t.keyOf).toHaveBeenCalledWith(tx, 'logo-1');
    expect(t.reads).toEqual([{ key: 'key-logo-1', open: false }]);
  });

  it('gives the saved choice and its version', async () => {
    const found = await build({ row: stored }).service.find(principal, 'inst');
    expect(found).toMatchObject({ version: 3, ...choices });
  });

  it.each([
    ['cannot be drawn', Buffer.from('RIFF0000WEBPVP8 ')],
    ['is not in the store', null],
  ])('says the logo is not printable when it %s', async (_name, logo) => {
    const found = await build({ logo }).service.find(principal, 'inst');
    expect(found.profile.logoPrintable).toBe(false);
  });

  it('reads no file for a school with no logo', async () => {
    const t = build({ profile: { ...profile, logoFileId: null } });
    const found = await t.service.find(principal, 'inst');
    expect(found.profile).toMatchObject({ logoUrl: null, logoPrintable: false });
    expect(t.reads).toEqual([]);
  });
});

describe('FeeReceiptSettingsService.save', () => {
  it('makes the row on the first save and audits what changed from nothing', async () => {
    const t = build();
    const saved = await t.service.save(principal, 'inst', { version: 0, ...choices });
    expect(saved).toMatchObject({ version: 1, ...choices });
    expect(t.find).toHaveBeenCalledWith(tx, 'inst', true);
    expect(t.insert).toHaveBeenCalledWith(tx, {
      society_id: 'soc',
      institution_id: 'inst',
      show_logo: true,
      show_address: true,
      address: null,
      show_phone: false,
      phone: '080 0000 0000',
      created_by: 'admin-1',
      updated_by: 'admin-1',
    });
    expect(t.audit.record).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        action: 'fee_receipt_settings.update',
        societyId: 'soc',
        institutionId: 'inst',
        entityId: 'set-1',
        before: expect.objectContaining({ showLogo: false, phone: null }) as object,
        after: choices,
      }),
    );
  });

  it('changes the row of the version read', async () => {
    const t = build({ row: stored });
    const saved = await t.service.save(principal, 'inst', {
      version: 3,
      ...choices,
      address: 'Opposite the lake',
    });
    expect(saved).toMatchObject({ version: 4, address: 'Opposite the lake' });
    expect(t.update).toHaveBeenCalledWith(
      tx,
      'set-1',
      expect.objectContaining({ address: 'Opposite the lake', updated_by: 'admin-1' }),
    );
    expect(t.audit.record).toHaveBeenCalledTimes(1);
  });

  it('reads the logo before the save and holds nothing while the store answers', async () => {
    const t = build({ row: stored });
    await t.service.save(principal, 'inst', { version: 3, ...choices, showPhone: true });
    expect(t.reads).toEqual([{ key: 'key-logo-1', open: false }]);
  });

  it('saves nothing when the store does not answer, so no save goes unsaid', async () => {
    const t = build({ row: stored, storeDown: true });
    await expect(
      t.service.save(principal, 'inst', { version: 3, ...choices, showPhone: true }),
    ).rejects.toThrow('the store did not answer');
    expect(t.update).not.toHaveBeenCalled();
    expect(t.audit.record).not.toHaveBeenCalled();
  });

  it('writes nothing when nothing changed', async () => {
    const t = build({ row: stored });
    await expect(
      t.service.save(principal, 'inst', { version: 3, ...choices }),
    ).resolves.toMatchObject({ version: 3 });
    expect(t.update).not.toHaveBeenCalled();
    expect(t.audit.record).not.toHaveBeenCalled();
  });

  it.each([
    ['a stale version', { row: stored }, 2],
    ['a version of a row that is not there', {}, 1],
    ['a first save beaten by another', { raced: true }, 0],
  ])('is 409 VERSION_CONFLICT for %s', async (_name, options: Options, version) => {
    const t = build(options);
    await expect(t.service.save(principal, 'inst', { version, ...choices })).rejects.toMatchObject({
      status: 409,
      code: 'VERSION_CONFLICT',
    });
    expect(t.audit.record).not.toHaveBeenCalled();
  });
});

describe('FeeReceiptSettingsService.preview', () => {
  it('draws a sample receipt with the choice sent, and writes nothing', async () => {
    const t = build({ year: { id: 'year', startDate: '2026-04-01', endDate: '2027-03-31' } });
    const pdf = await t.service.preview(principal, 'inst', choices);
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
    expect(pdf.toString('latin1')).toContain('/Subtype /Image');
    expect(t.reads).toEqual([{ key: 'key-logo-1', open: false }]);
    expect(t.insert).not.toHaveBeenCalled();
    expect(t.update).not.toHaveBeenCalled();
    expect(t.audit.record).not.toHaveBeenCalled();
  });

  it('draws one for a school between years and with its logo switched off', async () => {
    const t = build();
    const pdf = await t.service.preview(principal, 'inst', { ...choices, showLogo: false });
    expect(pdf.toString('latin1')).not.toContain('/Subtype /Image');
    expect(t.reads).toEqual([]);
  });
});
