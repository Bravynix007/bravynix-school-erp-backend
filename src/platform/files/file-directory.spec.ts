import { FixedClock } from '../../common/time/clock.js';
import type { Tx } from '../database/index.js';
import { FileDirectory } from './file-directory.js';
import { FilePurpose } from './file-purposes.js';
import type { FileRow, FilesRepository } from './files.repository.js';
import type { ObjectStorage } from './object-storage.js';

const tx = {} as Tx;
const clock = new FixedClock('2026-11-16T04:30:00.000Z');
const want = { purpose: FilePurpose.StaffPhoto, institutionId: 'institution-1' };

const ready = (changes: Partial<FileRow> = {}): FileRow =>
  ({
    id: 'file-1',
    file_status: 2,
    purpose: 4,
    institution_id: 'institution-1',
    ...changes,
  }) as FileRow;

const directory = (found: FileRow | undefined) =>
  new FileDirectory(
    { find: () => Promise.resolve(found) } as unknown as FilesRepository,
    { read: () => Promise.resolve(Buffer.from('a,b')) } as unknown as ObjectStorage,
    clock,
  );

const refusal = async (promise: Promise<void>) =>
  promise.then(
    () => null,
    (error: unknown) => error,
  );

describe('FileDirectory.requireReady', () => {
  it('takes a Ready file of the purpose, in the Institution', async () => {
    await expect(
      directory(ready()).requireReady(tx, 'file-1', want, 'photoFileId'),
    ).resolves.toBeUndefined();
  });

  it('answers 404 for a file that is not there or that the caller cannot see', async () => {
    expect(
      await refusal(directory(undefined).requireReady(tx, 'file-1', want, 'photoFileId')),
    ).toMatchObject({
      status: 404,
    });
  });

  it.each([
    ['still Pending', { file_status: 1 }],
    ['Rejected', { file_status: 3 }],
    ['Deleted', { file_status: 4 }],
    ['of another purpose', { purpose: 3 }],
    ['of another Institution', { institution_id: 'institution-2' }],
    ['of no Institution', { institution_id: null }],
  ])('refuses a file that is %s with 400 INVALID_VALUE on the field', async (_name, changes) => {
    const error = await refusal(
      directory(ready(changes)).requireReady(tx, 'file-1', want, 'photoFileId'),
    );
    expect(error).toMatchObject({
      status: 400,
      code: 'VALIDATION_FAILED',
      options: {
        errors: [expect.objectContaining({ field: 'photoFileId', code: 'INVALID_VALUE' })],
      },
    });
  });
});

const logo = (changes: Partial<FileRow> = {}) =>
  ready({ purpose: 1, institution_id: null, society_id: 'society-1', ...changes });

describe('FileDirectory.requireReady for a file of a named Society', () => {
  const societyLogo = {
    purpose: FilePurpose.SocietyLogo,
    institutionId: null,
    societyId: 'society-1',
  };

  it('takes a Ready file of the Society that names no Institution', async () => {
    await expect(
      directory(logo()).requireReady(tx, 'file-1', societyLogo, 'logoFileId'),
    ).resolves.toBeUndefined();
  });

  it.each([
    ['of another Society', { society_id: 'society-2' }],
    ['of an Institution', { institution_id: 'institution-1' }],
  ])('refuses a file that is %s with 400 on the field', async (_name, changes) => {
    expect(
      await refusal(directory(logo(changes)).requireReady(tx, 'file-1', societyLogo, 'logoFileId')),
    ).toMatchObject({
      status: 400,
      options: { errors: [expect.objectContaining({ field: 'logoFileId' })] },
    });
  });
});

describe('FileDirectory.requireReady and a file whose time has come', () => {
  it('refuses a Ready file past its delete_after, which the next sweep removes, with 400 INVALID_VALUE', async () => {
    const error = await refusal(
      directory(ready({ delete_after: new Date('2026-11-16T04:30:00.000Z') })).requireReady(
        tx,
        'file-1',
        want,
        'photoFileId',
      ),
    );
    expect(error).toMatchObject({
      status: 400,
      options: {
        errors: [expect.objectContaining({ field: 'photoFileId', code: 'INVALID_VALUE' })],
      },
    });
  });

  it('takes a Ready file whose delete_after is still to come', async () => {
    await expect(
      directory(ready({ delete_after: new Date('2026-11-16T04:30:01.000Z') })).requireReady(
        tx,
        'file-1',
        want,
        'photoFileId',
      ),
    ).resolves.toBeUndefined();
  });
});

describe('FileDirectory.briefs', () => {
  it('shows what a list needs of each file the caller can see, and leaves the rest out', async () => {
    const rows = [
      ready({
        id: 'a',
        content_type: 'application/pdf',
        size_bytes: 10,
        original_filename: 'a.pdf',
      }),
      ready({ id: 'b', content_type: 'image/png', size_bytes: 20, original_filename: null }),
    ];
    const findMany = vi.fn<FilesRepository['findMany']>().mockResolvedValue(rows);
    const files = new FileDirectory(
      { findMany } as unknown as FilesRepository,
      {} as unknown as ObjectStorage,
      clock,
    );
    expect(await files.briefs(tx, ['a', 'b', 'gone'])).toEqual(
      new Map([
        ['a', { id: 'a', contentType: 'application/pdf', sizeBytes: 10, fileName: 'a.pdf' }],
        ['b', { id: 'b', contentType: 'image/png', sizeBytes: 20, fileName: null }],
      ]),
    );
    expect(findMany).toHaveBeenCalledWith(tx, ['a', 'b', 'gone']);
  });
});

const uploaded = (changes: Partial<FileRow> = {}) =>
  ready({ purpose: 12, created_by: 'person-1', ...changes });

describe('FileDirectory.requireUploaded', () => {
  const upload = { ...want, purpose: FilePurpose.ImportCsv, uploadedBy: 'person-1' };

  it('takes a Ready file of the purpose that this person uploaded to the Institution', async () => {
    await expect(
      directory(uploaded()).requireUploaded(tx, 'file-1', upload, 'fileId'),
    ).resolves.toBeUndefined();
  });

  it('answers 404 for a file that is not there or that the caller cannot see', async () => {
    expect(
      await refusal(directory(undefined).requireUploaded(tx, 'file-1', upload, 'fileId')),
    ).toMatchObject({ status: 404 });
  });

  it.each([
    ['of another purpose', { purpose: 3 }],
    ['of another Institution', { institution_id: 'institution-2' }],
    ['uploaded by someone else', { created_by: 'person-2' }],
  ])('refuses a file that is %s with 400 INVALID_VALUE on the field', async (_name, changes) => {
    expect(
      await refusal(directory(uploaded(changes)).requireUploaded(tx, 'file-1', upload, 'fileId')),
    ).toMatchObject({
      status: 400,
      options: { errors: [expect.objectContaining({ field: 'fileId', code: 'INVALID_VALUE' })] },
    });
  });

  it.each([
    ['still Pending', 1],
    ['Rejected', 3],
    ['Deleted', 4],
  ])('refuses a file that is %s with 422 FILE_NOT_READY', async (_name, file_status) => {
    expect(
      await refusal(
        directory(uploaded({ file_status })).requireUploaded(tx, 'file-1', upload, 'fileId'),
      ),
    ).toMatchObject({ status: 422, code: 'FILE_NOT_READY' });
  });
});

describe('FileDirectory.requireUploaded for a record of the whole Society', () => {
  const society = {
    purpose: FilePurpose.ImportCsv,
    institutionId: null,
    uploadedBy: 'person-1',
  };

  it('takes a file of any Institution, still of the purpose and uploaded by this person', async () => {
    await expect(
      directory(uploaded({ institution_id: 'institution-9' })).requireUploaded(
        tx,
        'file-1',
        society,
        'fileId',
      ),
    ).resolves.toBeUndefined();
    expect(
      await refusal(
        directory(uploaded({ created_by: 'person-2' })).requireUploaded(
          tx,
          'file-1',
          society,
          'fileId',
        ),
      ),
    ).toMatchObject({ status: 400 });
  });
});

describe('FileDirectory.requireUploaded and a file whose time has come', () => {
  const upload = { ...want, purpose: FilePurpose.ImportCsv, uploadedBy: 'person-1' };

  it('refuses a Ready import file past its delete_after with 422 FILE_NOT_READY, and takes one before it', async () => {
    expect(
      await refusal(
        directory(uploaded({ delete_after: new Date('2026-11-16T04:30:00.000Z') })).requireUploaded(
          tx,
          'file-1',
          upload,
          'fileId',
        ),
      ),
    ).toMatchObject({ status: 422, code: 'FILE_NOT_READY' });
    await expect(
      directory(uploaded({ delete_after: new Date('2026-11-16T04:30:01.000Z') })).requireUploaded(
        tx,
        'file-1',
        upload,
        'fileId',
      ),
    ).resolves.toBeUndefined();
  });
});

const publicFile = (changes: Partial<FileRow> = {}) =>
  ready({ id: 'a', storage_bucket: 2, object_key: 'public/s/i/10/a', ...changes });

describe('FileDirectory.publicUrls', () => {
  const storage = { publicUrl: (key: string) => `https://files.test/${key}` } as ObjectStorage;
  const urls = (rows: FileRow[]) =>
    new FileDirectory(
      { findMany: () => Promise.resolve(rows) } as unknown as FilesRepository,
      storage,
      clock,
    ).publicUrls(
      tx,
      rows.map((row) => row.id),
    );
  it('gives the address of each Ready public file by its ID', async () => {
    expect(
      await urls([publicFile(), publicFile({ id: 'b', object_key: 'public/s/i/10/b' })]),
    ).toEqual(
      new Map([
        ['a', 'https://files.test/public/s/i/10/a'],
        ['b', 'https://files.test/public/s/i/10/b'],
      ]),
    );
  });

  it.each([
    ['private', { storage_bucket: 1 }],
    ['Pending', { file_status: 1 }],
    ['Deleted', { file_status: 4 }],
    ['past its delete_after', { delete_after: new Date('2026-11-16T04:30:00.000Z') }],
  ])('gives no address for a file that is %s', async (_name, changes) => {
    expect((await urls([publicFile(changes)])).size).toBe(0);
  });

  it('asks nothing of the store for no files', async () => {
    expect((await urls([])).size).toBe(0);
  });
});

describe('FileDirectory.institutionOf', () => {
  it('names the Institution a file was uploaded for, and null for a file that cannot be seen', async () => {
    await expect(directory(ready()).institutionOf(tx, 'file-1')).resolves.toBe('institution-1');
    await expect(directory(undefined).institutionOf(tx, 'file-1')).resolves.toBeNull();
  });
});

describe('FileDirectory.keyOf and read', () => {
  it('reads what a Ready file holds', async () => {
    const files = directory(ready({ object_key: 'k' }));
    const key = await files.keyOf(tx, 'file-1');
    expect(key).toBe('k');
    expect((await files.read(key))?.toString()).toBe('a,b');
  });

  it('has no key for no file, and for one that is not Ready or not there', async () => {
    expect(await directory(ready()).keyOf(tx, null)).toBeNull();
    expect(await directory(ready({ file_status: 1 })).keyOf(tx, 'file-1')).toBeNull();
    expect(await directory(undefined).keyOf(tx, 'file-1')).toBeNull();
  });

  it('reads nothing for no key', async () => {
    expect(await directory(ready()).read(null)).toBeNull();
  });
});

describe('FileDirectory.storeMade, discard and linkTo', () => {
  const made = {
    societyId: 'society-1',
    institutionId: 'institution-1',
    purpose: FilePurpose.FeeReceiptPdf,
    token: 'job-1',
    fileName: 'receipt.pdf',
    bytes: Buffer.from('%PDF-1.3'),
  };
  const KEY = 'society-1/institution-1/8/job-1';

  const world = (found?: FileRow) => {
    const files = {
      find: vi.fn<FilesRepository['find']>(() => Promise.resolve(found)),
      findByKey: vi.fn<FilesRepository['findByKey']>(() => Promise.resolve(found)),
      insert: vi.fn<FilesRepository['insert']>((_tx, values) =>
        Promise.resolve({ ...values, id: values.id } as FileRow),
      ),
      update: vi.fn<FilesRepository['update']>(() => Promise.resolve({} as FileRow)),
    };
    const storage = {
      store: vi.fn<ObjectStorage['store']>(() => Promise.resolve()),
      createDownload: vi.fn<ObjectStorage['createDownload']>((input) =>
        Promise.resolve({ url: `https://store.test/${input.key}`, expiresAt: input.expiresAt }),
      ),
    };
    return {
      files,
      storage,
      directory: new FileDirectory(
        files as unknown as FilesRepository,
        storage as unknown as ObjectStorage,
        clock,
      ),
    };
  };

  it('stores the bytes under a key made from the token and records a Ready private file with a checksum', async () => {
    const { files, storage, directory: made1 } = world();
    const id = await made1.storeMade(tx, made);
    expect(storage.store).toHaveBeenCalledWith(KEY, made.bytes, 'application/pdf');
    const row = files.insert.mock.calls[0]![1];
    expect(row).toMatchObject({
      id,
      society_id: 'society-1',
      institution_id: 'institution-1',
      created_by: null,
      storage_bucket: 1,
      object_key: KEY,
      purpose: 8,
      content_type: 'application/pdf',
      size_bytes: 8,
      original_filename: 'receipt.pdf',
      file_status: 2,
      confirmed_at: clock.now(),
    });
    expect(row.checksum_sha256?.length).toBe(32);
  });

  it('finds the file a job already made and makes no second one', async () => {
    const { files, storage, directory: made2 } = world(ready({ id: 'file-9' }));
    expect(await made2.storeMade(tx, made)).toBe('file-9');
    expect(files.findByKey).toHaveBeenCalledWith(tx, KEY);
    expect(storage.store).not.toHaveBeenCalled();
    expect(files.insert).not.toHaveBeenCalled();
  });

  it('lets a file go by giving it a delete_after of now', async () => {
    const { files, directory: made3 } = world();
    await made3.discard(tx, 'file-1');
    expect(files.update).toHaveBeenCalledWith(tx, 'file-1', { delete_after: clock.now() });
  });

  it('links a Ready file of the purpose for five minutes, under the name it keeps', async () => {
    const { storage, directory: made4 } = world(
      ready({
        purpose: 8,
        object_key: KEY,
        content_type: 'application/pdf',
        original_filename: 'r.pdf',
      }),
    );
    const ticket = await made4.linkTo(tx, 'file-1', FilePurpose.FeeReceiptPdf);
    expect(ticket).toEqual({
      url: `https://store.test/${KEY}`,
      expiresAt: new Date(clock.now().getTime() + 300_000),
    });
    expect(storage.createDownload).toHaveBeenCalledWith({
      key: KEY,
      contentType: 'application/pdf',
      fileName: 'r.pdf',
      expiresAt: new Date(clock.now().getTime() + 300_000),
    });
  });

  it('gives a link that shows the file and one that saves it, named with the ending of its type', async () => {
    const { storage, directory: made6 } = world(
      ready({ purpose: 15, object_key: KEY, content_type: 'image/jpeg' }),
    );
    const expiresAt = new Date(clock.now().getTime() + 300_000);
    expect(
      await made6.previewAndDownload(tx, 'file-1', FilePurpose.PlatformPaymentProof, 'proof-7'),
    ).toEqual({
      previewUrl: `https://store.test/${KEY}`,
      downloadUrl: `https://store.test/${KEY}`,
      contentType: 'image/jpeg',
      expiresAt,
    });
    expect(storage.createDownload.mock.calls.map(([input]) => input)).toEqual(
      [true, false].map((inline) => ({
        key: KEY,
        contentType: 'image/jpeg',
        fileName: 'proof-7.jpeg',
        expiresAt,
        inline,
      })),
    );
  });

  it('gives neither link to a file that is not a Ready one of the purpose', async () => {
    const { storage, directory: made7 } = world(ready({ purpose: 3 }));
    expect(
      await made7.previewAndDownload(tx, 'file-1', FilePurpose.PlatformPaymentProof, 'proof-7'),
    ).toBeNull();
    expect(storage.createDownload).not.toHaveBeenCalled();
  });

  it.each([
    ['not there', undefined],
    ['Pending', ready({ purpose: 8, file_status: 1 })],
    ['another purpose', ready({ purpose: 3 })],
    ['past its delete_after', ready({ purpose: 8, delete_after: clock.now() })],
  ])('gives no link to a file that is %s', async (_name, found) => {
    const { directory: made5 } = world(found);
    expect(await made5.linkTo(tx, 'file-1', FilePurpose.FeeReceiptPdf)).toBeNull();
  });
});
