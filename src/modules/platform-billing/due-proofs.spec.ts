import type { Principal } from '../../common/auth/access-token-verifier.js';
import { AppException } from '../../common/http/app-exception.js';
import type { AuditService } from '../../platform/audit/index.js';
import type { Tx } from '../../platform/database/index.js';
import type { FileDirectory } from '../../platform/files/index.js';
import type { SocietyDeletionRecords } from '../../platform/tenancy/index.js';
import type { DueProofRepository, DueProofRow } from './due-proof.repository.js';
import { DueProofs } from './due-proofs.js';
import type { DueRow } from './due.repository.js';

const tx = {} as Tx;
const admin = { personId: 'admin-1', roleCode: 1, societyId: null } as unknown as Principal;
const due = { id: 'due-1', society_id: 'society-1', institution_id: 'inst-1' } as DueRow;
const attached = new Date('2026-05-11T10:00:00.000Z');
const proof = (fileId = 'file-1'): DueProofRow => ({
  id: 'proof-1',
  created_at: attached,
  created_by: 'admin-1',
  society_id: 'society-1',
  institution_id: 'inst-1',
  due_id: 'due-1',
  file_id: fileId,
});

function build(current?: DueProofRow) {
  const find = vi.fn<DueProofRepository['find']>().mockResolvedValue(current);
  const findByFile = vi.fn<DueProofRepository['findByFile']>().mockResolvedValue(undefined);
  const insert = vi.fn<DueProofRepository['insert']>().mockResolvedValue(undefined);
  const remove = vi.fn<DueProofRepository['remove']>().mockResolvedValue(undefined);
  const requireReady = vi.fn<FileDirectory['requireReady']>().mockResolvedValue(undefined);
  const discard = vi.fn<FileDirectory['discard']>().mockResolvedValue(undefined);
  const briefs = vi
    .fn<FileDirectory['briefs']>()
    .mockResolvedValue(
      new Map([
        ['file-1', { id: 'file-1', contentType: 'image/png', sizeBytes: 12, fileName: null }],
      ]),
    );
  const holdBeforePurge = vi
    .fn<SocietyDeletionRecords['holdBeforePurge']>()
    .mockResolvedValue(true);
  const record = vi.fn<AuditService['record']>().mockResolvedValue('audit-1');
  const proofs = new DueProofs(
    { find, findByFile, insert, remove } as unknown as DueProofRepository,
    { requireReady, discard, briefs } as unknown as FileDirectory,
    { holdBeforePurge } as unknown as SocietyDeletionRecords,
    { record } as unknown as AuditService,
  );
  return { proofs, findByFile, insert, remove, requireReady, discard, holdBeforePurge, record };
}

const refused = async (work: Promise<unknown>) => {
  const error = await work.then(
    () => undefined,
    (thrown: unknown) => thrown,
  );
  expect(error).toBeInstanceOf(AppException);
  return [(error as AppException).status, (error as AppException).code];
};

const entry = (action: string, values: object) => ({
  action,
  societyId: 'society-1',
  institutionId: 'inst-1',
  entityType: 'platform_due_proof',
  entityId: 'due-1',
  ...values,
});

describe('DueProofs.set', () => {
  it('refuses on the field a file that another due takes between the look and the write', async () => {
    const t = build();
    t.insert.mockRejectedValue(
      Object.assign(new Error('duplicate key'), {
        code: '23505',
        constraint: 'uq_platform_due_proofs_file',
      }),
    );
    expect(await refused(t.proofs.set(tx, admin, due, 'file-1', 'proofFileId'))).toEqual([
      400,
      'VALIDATION_FAILED',
    ]);
    expect(t.record).not.toHaveBeenCalled();
  });

  it('passes on any other failure of the write', async () => {
    const t = build();
    t.insert.mockRejectedValue(new Error('connection lost'));
    await expect(t.proofs.set(tx, admin, due, 'file-1', 'fileId')).rejects.toThrow(
      'connection lost',
    );
  });

  it('takes a Ready proof of the due’s Institution and records it in a kind no school is shown', async () => {
    const t = build();
    await t.proofs.set(tx, admin, due, 'file-1', 'fileId');
    expect(t.requireReady).toHaveBeenCalledWith(
      tx,
      'file-1',
      { purpose: 15, institutionId: 'inst-1', societyId: 'society-1' },
      'fileId',
    );
    expect(t.insert).toHaveBeenCalledWith(tx, {
      created_by: 'admin-1',
      society_id: 'society-1',
      institution_id: 'inst-1',
      due_id: 'due-1',
      file_id: 'file-1',
    });
    expect(t.discard).not.toHaveBeenCalled();
    expect(t.record).toHaveBeenCalledWith(
      tx,
      entry('platform_due_proof.add', { before: undefined, after: { file_id: 'file-1' } }),
    );
  });

  it('replaces the one there is, and lets its file go', async () => {
    const t = build(proof('file-old'));
    await t.proofs.set(tx, admin, due, 'file-1', 'fileId');
    expect(t.remove).toHaveBeenCalledWith(tx, 'proof-1');
    expect(t.discard).toHaveBeenCalledWith(tx, 'file-old');
    expect(t.remove.mock.invocationCallOrder[0]).toBeLessThan(
      t.insert.mock.invocationCallOrder[0]!,
    );
    expect(t.record).toHaveBeenCalledWith(
      tx,
      entry('platform_due_proof.replace', {
        before: { file_id: 'file-old' },
        after: { file_id: 'file-1' },
      }),
    );
  });

  it('changes nothing for the file it already has', async () => {
    const t = build(proof());
    await t.proofs.set(tx, admin, due, 'file-1', 'fileId');
    for (const write of [t.requireReady, t.insert, t.remove, t.discard, t.record]) {
      expect(write).not.toHaveBeenCalled();
    }
  });

  it('refuses a file that already proves another due, naming the field', async () => {
    const t = build();
    t.findByFile.mockResolvedValue(proof());
    await expect(t.proofs.set(tx, admin, due, 'file-1', 'proofFileId')).rejects.toMatchObject({
      options: {
        errors: [expect.objectContaining({ field: 'proofFileId', code: 'INVALID_VALUE' })],
      },
    });
    expect(t.insert).not.toHaveBeenCalled();
  });

  it('keeps the proof there is when the new file is refused', async () => {
    const t = build(proof('file-old'));
    t.requireReady.mockRejectedValue(AppException.notFound());
    expect(await refused(t.proofs.set(tx, admin, due, 'file-1', 'fileId'))).toEqual([
      404,
      'NOT_FOUND',
    ]);
    expect(t.remove).not.toHaveBeenCalled();
    expect(t.discard).not.toHaveBeenCalled();
  });

  it('is 409 once the Society’s data is being deleted, before anything is read', async () => {
    const t = build();
    t.holdBeforePurge.mockResolvedValue(false);
    expect(await refused(t.proofs.set(tx, admin, due, 'file-1', 'fileId'))).toEqual([
      409,
      'INVALID_STATE',
    ]);
    expect(t.holdBeforePurge).toHaveBeenCalledWith(tx, 'society-1');
    expect(t.insert).not.toHaveBeenCalled();
  });
});

describe('DueProofs.clear and open', () => {
  it('takes the proof off, lets its file go and records it', async () => {
    const t = build(proof());
    await t.proofs.clear(tx, due);
    expect(t.remove).toHaveBeenCalledWith(tx, 'proof-1');
    expect(t.discard).toHaveBeenCalledWith(tx, 'file-1');
    expect(t.record).toHaveBeenCalledWith(
      tx,
      entry('platform_due_proof.remove', { before: { file_id: 'file-1' } }),
    );
  });

  it('gives the file for a link, and records that it was opened', async () => {
    const t = build(proof());
    expect(await t.proofs.open(tx, due)).toBe('file-1');
    expect(t.record).toHaveBeenCalledWith(tx, entry('platform_due_proof.open', {}));
    expect(t.discard).not.toHaveBeenCalled();
  });

  it('answers 404 for a due with no proof, and records nothing', async () => {
    const t = build();
    expect(await refused(t.proofs.clear(tx, due))).toEqual([404, 'NOT_FOUND']);
    expect(await refused(t.proofs.open(tx, due))).toEqual([404, 'NOT_FOUND']);
    expect(t.record).not.toHaveBeenCalled();
  });
});

describe('DueProofs.view', () => {
  it('says what the file is, when it was attached and by whom', async () => {
    expect(await build(proof()).proofs.view(tx, 'due-1')).toEqual({
      contentType: 'image/png',
      sizeBytes: 12,
      attachedAt: attached,
      attachedBy: 'admin-1',
    });
  });

  it('is null for a due with none', async () => {
    expect(await build().proofs.view(tx, 'due-1')).toBeNull();
  });
});
