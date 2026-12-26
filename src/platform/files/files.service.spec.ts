import { createHash } from 'node:crypto';
import type { Principal } from '../../common/auth/access-token-verifier.js';
import { AppException } from '../../common/http/app-exception.js';
import { FixedClock } from '../../common/time/clock.js';
import type { AuditService } from '../audit/index.js';
import type { DatabaseService, Tx } from '../database/index.js';
import type { ScopeService, SocietyDeletionRecords } from '../tenancy/index.js';
import type { FileReaders } from './file-readers.js';
import type { FilesRepository, FileRow } from './files.repository.js';
import { FilesService } from './files.service.js';
import type { ImageFetcher } from './image-fetcher.js';
import { ImportLimiter } from './import-limiter.js';
import { ObjectStorage } from './object-storage.js';
import { UrlFetchFailed, UrlNotAllowed } from './url-fence.js';

const admin = (overrides: Partial<Principal> = {}): Principal =>
  ({
    personId: 'admin-1',
    sessionId: 'session-1',
    roleCode: 3,
    societyId: 'society-1',
    clientType: 'mobile',
    viaSupportAccess: false,
    displayName: null,
    ...overrides,
  }) as Principal;

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);

const file = (overrides: Partial<FileRow> = {}): FileRow => ({
  id: 'file-1',
  created_at: new Date('2026-11-08T10:00:00.000Z'),
  created_by: 'admin-1',
  society_id: 'society-1',
  institution_id: 'institution-1',
  storage_bucket: 1,
  object_key: 'society-1/institution-1/3/abc',
  purpose: 3,
  content_type: 'image/jpeg',
  size_bytes: JPEG.length,
  original_filename: null,
  checksum_sha256: null,
  file_status: 1,
  confirmed_at: null,
  delete_after: new Date('2026-11-09T10:00:00.000Z'),
  deleted_at: null,
  ...overrides,
});

const fail = async (work: Promise<unknown>) => {
  try {
    await work;
  } catch (error) {
    if (error instanceof AppException) return { status: error.status as number, code: error.code };
    throw error;
  }
  throw new Error('expected a refusal');
};

function build(stored: FileRow | null = file(), bytes: Buffer | null = JPEG) {
  const clock = new FixedClock('2026-11-08T10:00:00.000Z');
  const tx = {} as Tx;
  const transaction = vi.fn<DatabaseService['transaction']>((_tenant, work) => work(tx));
  const find = vi.fn<FilesRepository['find']>().mockResolvedValue(stored ?? undefined);
  const insert = vi
    .fn<FilesRepository['insert']>()
    .mockImplementation((_tx, values) => Promise.resolve(file(values as Partial<FileRow>)));
  const settlePending = vi
    .fn<FilesRepository['settlePending']>()
    .mockImplementation((_tx, id, changes) =>
      Promise.resolve(file({ ...stored, ...(changes as Partial<FileRow>), id })),
    );
  const read = vi.fn<ObjectStorage['read']>().mockResolvedValue(bytes);
  const remove = vi.fn<ObjectStorage['remove']>().mockResolvedValue();
  const createUpload = vi.fn<ObjectStorage['createUpload']>().mockImplementation((input) =>
    Promise.resolve({
      url: 'http://store/up',
      method: 'POST',
      fields: {},
      headers: {},
      expiresAt: input.expiresAt,
    }),
  );
  const createDownload = vi
    .fn<ObjectStorage['createDownload']>()
    .mockImplementation((input) =>
      Promise.resolve({ url: 'http://store/down', expiresAt: input.expiresAt }),
    );
  const publicUrl = vi
    .fn<ObjectStorage['publicUrl']>()
    .mockImplementation((key) => `https://cdn.test/${key}`);
  const tenant = {
    personId: 'admin-1',
    roleCode: 3,
    societyId: 'society-1',
    institutionIds: ['institution-1'],
  };
  const requireInstitution = vi.fn<ScopeService['requireInstitution']>().mockResolvedValue({
    institutionId: 'institution-1',
    societyId: 'society-1',
    tenant,
  });
  const forPrincipal = vi.fn<ScopeService['forPrincipal']>().mockResolvedValue({ tenant } as never);
  const platformTenant = { personId: 'sa-1', roleCode: 1, societyId: 'society-1' };
  const requirePlatformSociety = vi
    .fn<ScopeService['requirePlatformSociety']>()
    .mockResolvedValue(platformTenant);
  const requirePlatformInstitution = vi
    .fn<ScopeService['requirePlatformInstitution']>()
    .mockResolvedValue({
      institutionId: 'institution-1',
      societyId: 'society-1',
      tenant: platformTenant,
    });
  const holdBeforePurge = vi
    .fn<SocietyDeletionRecords['holdBeforePurge']>()
    .mockResolvedValue(true);
  const record = vi.fn<AuditService['record']>().mockResolvedValue('audit-1');
  const store = vi.fn<ObjectStorage['store']>().mockResolvedValue(undefined);
  const fetchImage = vi.fn<ImageFetcher['fetch']>();
  const mayOpen = vi.fn<FileReaders['mayOpen']>().mockResolvedValue(false);
  const childTenant = { personId: 'parent-1', roleCode: 5, childIds: ['student-1'] };
  const parentTenant = vi.fn<FileReaders['parentTenant']>().mockResolvedValue(childTenant);
  const service = new FilesService(
    { transaction } as unknown as DatabaseService,
    { find, insert, settlePending } as unknown as FilesRepository,
    { read, remove, store, createUpload, createDownload, publicUrl } as unknown as ObjectStorage,
    {
      requireInstitution,
      forPrincipal,
      requirePlatformSociety,
      requirePlatformInstitution,
    } as unknown as ScopeService,
    { record } as unknown as AuditService,
    clock,
    { mayOpen, parentTenant } as unknown as FileReaders,
    { fetch: fetchImage } as unknown as ImageFetcher,
    new ImportLimiter(clock),
    { holdBeforePurge } as unknown as SocietyDeletionRecords,
  );
  return {
    service,
    find,
    insert,
    settlePending,
    read,
    remove,
    createUpload,
    createDownload,
    publicUrl,
    store,
    fetchImage,
    requireInstitution,
    requirePlatformSociety,
    requirePlatformInstitution,
    holdBeforePurge,
    platformTenant,
    record,
    mayOpen,
    parentTenant,
    childTenant,
    forPrincipal,
    transaction,
  };
}

const request = (overrides: Record<string, unknown> = {}) => ({
  purpose: 3,
  institutionId: 'institution-1',
  contentType: 'image/jpeg',
  sizeBytes: 1000,
  fileName: 'photo.jpg',
  ...overrides,
});

const proof = () => request({ purpose: 15, contentType: 'application/pdf' }) as never;
const superAdmin = () => admin({ personId: 'sa-1', roleCode: 1, societyId: null });
const societyLogo = (overrides: Record<string, unknown> = {}) => {
  const { institutionId: _left, ...body } = request({ purpose: 1, ...overrides });
  return { societyId: 'society-1', ...body };
};

describe('FilesService', () => {
  describe('requestUpload (FIL-01)', () => {
    it('records a Pending file under the Institution and answers with a five-minute ticket', async () => {
      const t = build();
      const grant = await t.service.requestUpload(admin(), request() as never);
      expect(grant).toMatchObject({ fileId: expect.any(String), maxBytes: 5_242_880 });
      expect(grant.upload.expiresAt).toEqual(new Date('2026-11-08T10:05:00.000Z'));
      const [, row] = t.insert.mock.calls[0]!;
      expect(row).toMatchObject({
        created_by: 'admin-1',
        society_id: 'society-1',
        institution_id: 'institution-1',
        storage_bucket: 1,
        purpose: 3,
        content_type: 'image/jpeg',
        size_bytes: 1000,
        delete_after: new Date('2026-11-09T10:00:00.000Z'),
      });
      expect(row.object_key).toMatch(/^society-1\/institution-1\/3\/[\w-]+$/);
      expect(t.createUpload).toHaveBeenCalledWith(
        expect.objectContaining({
          key: row.object_key,
          contentType: 'image/jpeg',
          maxBytes: 5_242_880,
        }),
      );
    });

    it('puts an event image in the public bucket, under public/, with the size the client declared', async () => {
      const t = build();
      await t.service.requestUpload(admin(), request({ purpose: 10 }) as never);
      const [, row] = t.insert.mock.calls[0]!;
      expect(row).toMatchObject({ storage_bucket: 2, purpose: 10 });
      expect(row.object_key).toMatch(/^public\/society-1\/institution-1\/10\/[\w-]+$/);
      expect(t.createUpload).toHaveBeenCalledWith(
        expect.objectContaining({ key: row.object_key, sizeBytes: 1000 }),
      );
    });

    it('keeps the name of a document but not of a photo, and strips any path from it', async () => {
      const t = build();
      await t.service.requestUpload(admin(), request({ purpose: 3, fileName: 'me.jpg' }) as never);
      await t.service.requestUpload(
        admin(),
        request({
          purpose: 5,
          contentType: 'application/pdf',
          fileName: '..\\..\\etc/form\u0000.pdf',
        }) as never,
      );
      expect(t.insert.mock.calls[0]![1].original_filename).toBeNull();
      expect(t.insert.mock.calls[1]![1].original_filename).toBe('form.pdf');
    });

    it('takes exactly 5 MB, and keeps no name for a path with none', async () => {
      const t = build();
      await t.service.requestUpload(admin(), request({ sizeBytes: 5_242_880 }) as never);
      await t.service.requestUpload(
        admin(),
        request({ purpose: 5, contentType: 'application/pdf', fileName: 'docs/' }) as never,
      );
      await t.service.requestUpload(
        admin(),
        request({ purpose: 5, contentType: 'application/pdf', fileName: 'a\u200Bb.pdf' }) as never,
      );
      expect(t.insert.mock.calls[0]![1].size_bytes).toBe(5_242_880);
      expect(t.insert.mock.calls[1]![1].original_filename).toBeNull();
      expect(t.insert.mock.calls[2]![1].original_filename).toBe('ab.pdf');
    });

    it('refuses more than 5 MB with 413 and a type the purpose does not take with 415', async () => {
      const t = build();
      expect(
        await fail(t.service.requestUpload(admin(), request({ sizeBytes: 5_242_881 }) as never)),
      ).toEqual({
        status: 413,
        code: 'FILE_TOO_LARGE',
      });
      expect(
        await fail(
          t.service.requestUpload(admin(), request({ contentType: 'application/pdf' }) as never),
        ),
      ).toEqual({ status: 415, code: 'FILE_TYPE_NOT_ALLOWED' });
      expect(
        await fail(
          t.service.requestUpload(
            admin(),
            request({ purpose: 12, contentType: 'image/png' }) as never,
          ),
        ),
      ).toEqual({ status: 415, code: 'FILE_TYPE_NOT_ALLOWED' });
      expect(t.insert).not.toHaveBeenCalled();
    });

    it('refuses a role the purpose does not allow, before reaching the Institution', async () => {
      const t = build();
      expect(
        await fail(t.service.requestUpload(admin({ roleCode: 4 }), request() as never)),
      ).toMatchObject({
        status: 403,
      });
      expect(t.requireInstitution).not.toHaveBeenCalled();
    });
  });

  describe('requestUpload of a logo (FIL-01, purposes 1 and 2)', () => {
    it('puts a Society logo of Super Admin under public/ and _society, in the Society named, with no Institution', async () => {
      const t = build();
      await t.service.requestUpload(superAdmin(), societyLogo() as never);
      expect(t.requirePlatformSociety).toHaveBeenCalledWith(superAdmin(), 'society-1');
      expect(t.requireInstitution).not.toHaveBeenCalled();
      expect(t.transaction).toHaveBeenCalledWith(t.platformTenant, expect.any(Function));
      const [, row] = t.insert.mock.calls[0]!;
      expect(row).toMatchObject({
        created_by: 'sa-1',
        society_id: 'society-1',
        institution_id: null,
        storage_bucket: 2,
        purpose: 1,
      });
      expect(row.object_key).toMatch(/^public\/society-1\/_society\/1\/[\w-]+$/);
    });

    it('answers 404 for a Society that is not there or not active, and records nothing', async () => {
      const t = build();
      t.requirePlatformSociety.mockRejectedValueOnce(AppException.notFound());
      expect(
        await fail(t.service.requestUpload(superAdmin(), societyLogo() as never)),
      ).toMatchObject({
        status: 404,
      });
      expect(t.insert).not.toHaveBeenCalled();
    });

    it('asks for the Society, not an Institution, for a Society logo, and the other way round', async () => {
      const t = build();
      expect(
        await fail(t.service.requestUpload(superAdmin(), request({ purpose: 1 }) as never)),
      ).toMatchObject({ status: 400 });
      expect(
        await fail(
          t.service.requestUpload(superAdmin(), {
            ...request({ purpose: 1 }),
            institutionId: undefined,
          } as never),
        ),
      ).toMatchObject({ status: 400 });
      expect(
        await fail(
          t.service.requestUpload(admin(), {
            ...request({ purpose: 2 }),
            societyId: 'society-1',
          } as never),
        ),
      ).toMatchObject({ status: 400 });
      expect(
        await fail(
          t.service.requestUpload(admin(), {
            ...request({ purpose: 2 }),
            institutionId: undefined,
          } as never),
        ),
      ).toMatchObject({ status: 400 });
      expect(t.insert).not.toHaveBeenCalled();
    });

    it('lets only Super Admin upload a Society logo, and not an Institution logo', async () => {
      const t = build();
      for (const roleCode of [2, 3, 4] as const) {
        expect(
          await fail(t.service.requestUpload(admin({ roleCode }), societyLogo() as never)),
        ).toMatchObject({ status: 403 });
      }
      expect(
        await fail(t.service.requestUpload(superAdmin(), request({ purpose: 2 }) as never)),
      ).toMatchObject({ status: 403 });
      expect(t.requirePlatformSociety).not.toHaveBeenCalled();
    });

    it('puts an Institution logo of an Owner or Admin in the public bucket of that Institution', async () => {
      const t = build();
      await t.service.requestUpload(admin({ roleCode: 2 }), request({ purpose: 2 }) as never);
      await t.service.requestUpload(admin(), request({ purpose: 2 }) as never);
      for (const [, row] of t.insert.mock.calls) {
        expect(row).toMatchObject({
          storage_bucket: 2,
          purpose: 2,
          institution_id: 'institution-1',
        });
        expect(row.object_key).toMatch(/^public\/society-1\/institution-1\/2\/[\w-]+$/);
      }
      expect(
        await fail(
          t.service.requestUpload(admin({ roleCode: 4 }), request({ purpose: 2 }) as never),
        ),
      ).toMatchObject({ status: 403 });
    });
  });

  describe('requestUpload of a platform payment proof (FIL-01, purpose 15)', () => {
    it('puts it privately under the Institution Super Admin names, with no name kept', async () => {
      const t = build();
      await t.service.requestUpload(superAdmin(), proof());
      expect(t.requirePlatformInstitution).toHaveBeenCalledWith(superAdmin(), 'institution-1');
      expect(t.requireInstitution).not.toHaveBeenCalled();
      expect(t.holdBeforePurge).toHaveBeenCalledWith(expect.anything(), 'society-1');
      expect(t.transaction).toHaveBeenCalledWith(t.platformTenant, expect.any(Function));
      const [, row] = t.insert.mock.calls[0]!;
      expect(row).toMatchObject({
        institution_id: 'institution-1',
        storage_bucket: 1,
        purpose: 15,
        original_filename: null,
      });
      expect(row.object_key).toMatch(/^society-1\/institution-1\/15\/[\w-]+$/);
    });

    it('is 409 once the Society’s data is being deleted, and nothing is stored', async () => {
      const t = build();
      t.holdBeforePurge.mockResolvedValue(false);
      await expect(t.service.requestUpload(superAdmin(), proof())).rejects.toMatchObject({
        code: 'INVALID_STATE',
      });
      expect(t.insert).not.toHaveBeenCalled();
      expect(t.createUpload).not.toHaveBeenCalled();
    });

    it('is Super Admin’s alone: an Owner or Admin gets 403 before anything is read', async () => {
      const t = build();
      for (const roleCode of [2, 3] as const) {
        await expect(t.service.requestUpload(admin({ roleCode }), proof())).rejects.toMatchObject({
          code: 'FORBIDDEN',
        });
      }
      expect(t.requirePlatformInstitution).not.toHaveBeenCalled();
      expect(t.requireInstitution).not.toHaveBeenCalled();
    });
  });

  describe('importFromUrl (FIL-04)', () => {
    const body = { institutionId: 'institution-1', url: 'https://example.com/banner.jpg' };

    it('stores the picture in the public store and answers a Ready file of purpose 11 with its address', async () => {
      const t = build();
      t.fetchImage.mockResolvedValue({ bytes: JPEG, contentType: 'image/jpeg' });
      const result = await t.service.importFromUrl(admin(), body);
      expect(t.store).toHaveBeenCalledWith(
        expect.stringMatching(/^public\/society-1\/institution-1\/11\/[0-9a-f-]+$/),
        JPEG,
        'image/jpeg',
      );
      expect(t.insert).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          purpose: 11,
          file_status: 2,
          storage_bucket: 2,
          created_by: 'admin-1',
          size_bytes: JPEG.length,
          content_type: 'image/jpeg',
          checksum_sha256: createHash('sha256').update(JPEG).digest(),
        }),
      );
      expect(result).toMatchObject({ purpose: 11, fileStatus: 2, url: expect.any(String) });
    });

    it('is for Owners and Admins of an Institution they reach only', async () => {
      const teacher = build();
      expect(await fail(teacher.service.importFromUrl(admin({ roleCode: 4 }), body))).toMatchObject(
        { status: 403 },
      );
      expect(teacher.fetchImage).not.toHaveBeenCalled();
      const outside = build();
      outside.requireInstitution.mockRejectedValue(AppException.notFound());
      expect(await fail(outside.service.importFromUrl(admin(), body))).toMatchObject({
        status: 404,
      });
      expect(outside.fetchImage).not.toHaveBeenCalled();
    });

    it('answers 422 URL_NOT_ALLOWED and URL_FETCH_FAILED, and stores nothing', async () => {
      const t = build();
      t.fetchImage.mockRejectedValueOnce(new UrlNotAllowed());
      expect(await fail(t.service.importFromUrl(admin(), body))).toMatchObject({
        status: 422,
        code: 'URL_NOT_ALLOWED',
      });
      t.fetchImage.mockRejectedValueOnce(new UrlFetchFailed());
      expect(await fail(t.service.importFromUrl(admin(), body))).toMatchObject({
        status: 422,
        code: 'URL_FETCH_FAILED',
      });
      t.fetchImage.mockRejectedValueOnce(new Error('boom'));
      await expect(t.service.importFromUrl(admin(), body)).rejects.toThrow('boom');
      expect(t.store).not.toHaveBeenCalled();
      expect(t.insert).not.toHaveBeenCalled();
    });

    it('takes 5 tries a minute and answers 429 for the sixth, even when they were refused', async () => {
      const t = build();
      t.fetchImage.mockRejectedValue(new UrlNotAllowed());
      for (let i = 0; i < 5; i += 1) await fail(t.service.importFromUrl(admin(), body));
      const sixth = await fail(t.service.importFromUrl(admin(), body));
      expect(sixth).toMatchObject({ status: 429, code: 'RATE_LIMITED' });
      expect(t.fetchImage).toHaveBeenCalledTimes(5);
    });

    it('removes the stored picture when its row cannot be written', async () => {
      const t = build();
      t.fetchImage.mockResolvedValue({ bytes: JPEG, contentType: 'image/jpeg' });
      t.insert.mockRejectedValue(new Error('database down'));
      await expect(t.service.importFromUrl(admin(), body)).rejects.toThrow('database down');
      expect(t.remove).toHaveBeenCalledWith(t.store.mock.calls[0]![0]);
    });
  });

  describe('confirm (FIL-02)', () => {
    it('reads what arrived, and calls the file Ready with its checksum', async () => {
      const t = build();
      const ready = await t.service.confirm(admin(), 'file-1');
      expect(ready).toEqual({
        id: 'file-1',
        purpose: 3,
        contentType: 'image/jpeg',
        sizeBytes: JPEG.length,
        fileStatus: 2,
      });
      const [, id, changes] = t.settlePending.mock.calls[0]!;
      expect(id).toBe('file-1');
      expect(changes).toMatchObject({
        file_status: 2,
        confirmed_at: new Date('2026-11-08T10:00:00.000Z'),
        checksum_sha256: createHash('sha256').update(JPEG).digest(),
        delete_after: null,
      });
    });

    it('gives a public file, an event image, the address anyone can read it at', async () => {
      const t = build(
        file({
          purpose: 10,
          storage_bucket: 2,
          object_key: 'public/society-1/institution-1/10/abc',
        }),
      );
      const ready = await t.service.confirm(admin(), 'file-1');
      expect(ready.url).toBe('https://cdn.test/public/society-1/institution-1/10/abc');
    });

    it('gives no address for a private file', async () => {
      expect((await build().service.confirm(admin(), 'file-1')).url).toBeUndefined();
    });

    it('keeps an import for seven days', async () => {
      const csv = Buffer.from('Name,RollNumber\n');
      const t = build(file({ purpose: 12, content_type: 'text/csv', size_bytes: csv.length }), csv);
      await t.service.confirm(admin(), 'file-1');
      expect(t.settlePending.mock.calls[0]![2]).toMatchObject({
        delete_after: new Date('2026-11-15T10:00:00.000Z'),
      });
    });

    it('is 404 for a file that is not the caller’s, is missing, or was rejected or deleted', async () => {
      expect(await fail(build(null).service.confirm(admin(), 'file-1'))).toMatchObject({
        status: 404,
      });
      expect(
        await fail(build().service.confirm(admin({ personId: 'other' }), 'file-1')),
      ).toMatchObject({
        status: 404,
      });
      expect(
        await fail(build(file({ file_status: 3 })).service.confirm(admin(), 'file-1')),
      ).toMatchObject({
        status: 404,
      });
      expect(
        await fail(build(file({ file_status: 4 })).service.confirm(admin(), 'file-1')),
      ).toMatchObject({
        status: 404,
      });
    });

    it('is 404 for a Pending file whose 24 hours have passed, which the next sweep removes', async () => {
      const due = build(file({ delete_after: new Date('2026-11-08T10:00:00.000Z') }));
      expect(await fail(due.service.confirm(admin(), 'file-1'))).toEqual({
        status: 404,
        code: 'NOT_FOUND',
      });
      expect(due.read).not.toHaveBeenCalled();
      const early = build(file({ delete_after: new Date('2026-11-08T10:00:01.000Z') }));
      expect((await early.service.confirm(admin(), 'file-1')).fileStatus).toBe(2);
    });

    it('is 409 for a second confirm, and for a race lost to another confirm', async () => {
      const done = build(file({ file_status: 2 }));
      expect(await fail(done.service.confirm(admin(), 'file-1'))).toEqual({
        status: 409,
        code: 'ALREADY_CONFIRMED',
      });
      expect(done.read).not.toHaveBeenCalled();
      const raced = build();
      raced.settlePending.mockResolvedValue(undefined);
      expect(await fail(raced.service.confirm(admin(), 'file-1'))).toMatchObject({ status: 409 });
    });

    it('is 422 UPLOAD_NOT_FOUND when nothing arrived, and the file stays Pending', async () => {
      const t = build(file(), null);
      expect(await fail(t.service.confirm(admin(), 'file-1'))).toEqual({
        status: 422,
        code: 'UPLOAD_NOT_FOUND',
      });
      expect(t.settlePending).not.toHaveBeenCalled();
      expect(t.remove).not.toHaveBeenCalled();
    });

    it.each([
      ['the wrong size', JPEG.subarray(0, 4), JPEG.length],
      ['the wrong type', Buffer.from('%PDF-1.7 and some more bytes'), JPEG.length],
      [
        'the right size but another type',
        Buffer.from('%PDF-1.7 '.padEnd(JPEG.length, 'x')),
        JPEG.length,
      ],
    ])(
      'discards a file with %s: object removed, file Rejected, 422 FILE_CHECK_FAILED',
      async (_name, bytes, declaredSize) => {
        const t = build(file({ size_bytes: declaredSize }), bytes);
        expect(await fail(t.service.confirm(admin(), 'file-1'))).toEqual({
          status: 422,
          code: 'FILE_CHECK_FAILED',
        });
        expect(t.remove).toHaveBeenCalledWith('society-1/institution-1/3/abc');
        expect(t.settlePending.mock.calls[0]![2]).toMatchObject({
          file_status: 3,
          deleted_at: new Date('2026-11-08T10:00:00.000Z'),
        });
      },
    );
  });

  describe('download (FIL-03)', () => {
    it('gives the uploader a five-minute link, with the name for a document', async () => {
      const t = build(file({ file_status: 2, original_filename: 'form.pdf' }));
      const link = await t.service.download(admin(), 'file-1');
      expect(link.expiresAt).toEqual(new Date('2026-11-08T10:05:00.000Z'));
      expect(t.createDownload).toHaveBeenCalledWith(
        expect.objectContaining({ contentType: 'image/jpeg', fileName: 'form.pdf' }),
      );
    });

    it('gives a public file its public address, which does not expire, and makes no link', async () => {
      const t = build(
        file({
          file_status: 2,
          purpose: 10,
          storage_bucket: 2,
          object_key: 'public/society-1/institution-1/10/abc',
        }),
      );
      expect(await t.service.download(admin(), 'file-1')).toEqual({
        url: 'https://cdn.test/public/society-1/institution-1/10/abc',
        expiresAt: null,
      });
      expect(t.createDownload).not.toHaveBeenCalled();
    });

    it('gives an Owner or Admin another person’s file; row-level security has narrowed them to their Institutions', async () => {
      const row = file({ file_status: 2, created_by: 'someone-else' });
      expect(
        (await build(row).service.download(admin({ personId: 'o', roleCode: 2 }), 'file-1')).url,
      ).toBe('http://store/down');
    });

    it('asks the owner of the purpose for anyone but an Owner or Admin, and is 404 when it says no', async () => {
      const row = file({ file_status: 2, purpose: 6, content_type: 'application/pdf' });
      const teacher = admin({ personId: 'user-1', roleCode: 4 });
      const refused = build(row);
      expect(await fail(refused.service.download(teacher, 'file-1'))).toMatchObject({
        status: 404,
      });
      expect(refused.mayOpen).toHaveBeenCalledWith(expect.anything(), 'user-1', row);
      expect(refused.record).not.toHaveBeenCalled();
      const allowed = build(row);
      allowed.mayOpen.mockResolvedValue(true);
      expect((await allowed.service.download(teacher, 'file-1')).url).toBe('http://store/down');
      expect(allowed.record).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ action: 'file.download', entityId: 'file-1' }),
      );
    });

    it('opens a parent’s request in the tenant of the child the file belongs to, with no Institution scope read', async () => {
      const t = build(file({ file_status: 2, purpose: 5, content_type: 'application/pdf' }));
      const parent = admin({ personId: 'parent-1', roleCode: 5, societyId: null });
      expect((await t.service.download(parent, 'file-1')).url).toBe('http://store/down');
      expect(t.parentTenant).toHaveBeenCalledWith(parent, 'file-1');
      expect(t.transaction).toHaveBeenCalledWith(t.childTenant, expect.any(Function));
      expect(t.forPrincipal).not.toHaveBeenCalled();
      expect(t.mayOpen).not.toHaveBeenCalled();
      expect(t.record).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ action: 'file.download', entityId: 'file-1' }),
      );
    });

    it('answers a parent as the child does: the refusal of the lookup, and no file when row-level security shows none', async () => {
      const refused = build(file({ file_status: 2 }));
      refused.parentTenant.mockRejectedValue(AppException.notFound());
      const parent = admin({ personId: 'parent-1', roleCode: 5, societyId: null });
      expect(await fail(refused.service.download(parent, 'file-1'))).toMatchObject({ status: 404 });
      expect(refused.find).not.toHaveBeenCalled();
      const hidden = build(null);
      expect(await fail(hidden.service.download(parent, 'file-1'))).toMatchObject({ status: 404 });
    });

    it('does not ask the owner of the purpose for an Owner or Admin', async () => {
      const t = build(file({ file_status: 2 }));
      await t.service.download(admin({ roleCode: 3 }), 'file-1');
      await t.service.download(admin({ roleCode: 2 }), 'file-1');
      expect(t.mayOpen).not.toHaveBeenCalled();
    });

    it('is 404 for a purpose nobody registered', async () => {
      expect(
        await fail(build(file({ file_status: 2, purpose: 9 })).service.download(admin(), 'file-1')),
      ).toMatchObject({ status: 404 });
    });

    it('is 404 for a file that is missing or not Ready', async () => {
      expect(await fail(build(null).service.download(admin(), 'file-1'))).toMatchObject({
        status: 404,
      });
      expect(await fail(build(file()).service.download(admin(), 'file-1'))).toMatchObject({
        status: 404,
      });
    });

    it('audits the link of a document, and of an import, but not of a photo', async () => {
      const document = build(file({ file_status: 2, purpose: 5, content_type: 'application/pdf' }));
      await document.service.download(admin(), 'file-1');
      expect(document.record).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          action: 'file.download',
          institutionId: 'institution-1',
          societyId: 'society-1',
          entityType: 'file',
          entityId: 'file-1',
        }),
      );
      const photo = build(file({ file_status: 2 }));
      await photo.service.download(admin(), 'file-1');
      expect(photo.record).not.toHaveBeenCalled();
    });
  });
});
