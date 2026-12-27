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
const due = {
  id: 'due-1',
  society_id: 'society-1',
  institution_id: 'inst-1',
  invoice_no: 'BNX/FY2026-27/0007',
} as DueRow;
const attached = new Date('2026-05-11T10:00:00.000Z');
const proof = (fileId = 'file-1'): DueProofRow => ({
  id: 'proof-1',
  created_at: attached,
  created_by: 'admin-1',
  society_id: 'society-1',
  institution_id: 'inst-1',
  due_id: 'due-1',
  file_id: fileId,
  shown_to_school: false,
});
const shownProof = (): DueProofRow => ({ ...proof(), shown_to_school: true });
const choice = (showToSchool?: boolean) => ({ fileId: 'file-1', showToSchool });
const links = {
  previewUrl: 'https://files.test/preview',
  downloadUrl: 'https://files.test/download',
  contentType: 'image/png',
  expiresAt: new Date('2026-05-11T10:05:00.000Z'),
};

function build(current?: DueProofRow) {
  const find = vi.fn<DueProofRepository['find']>().mockResolvedValue(current);
  const findByFile = vi.fn<DueProofRepository['findByFile']>().mockResolvedValue(undefined);
  const insert = vi.fn<DueProofRepository['insert']>().mockResolvedValue(undefined);
  const remove = vi.fn<DueProofRepository['remove']>().mockResolvedValue(undefined);
  const show = vi.fn<DueProofRepository['show']>().mockResolvedValue(undefined);
  const previewAndDownload = vi.fn<FileDirectory['previewAndDownload']>().mockResolvedValue(links);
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
    { find, findByFile, insert, remove, show } as unknown as DueProofRepository,
    { requireReady, discard, briefs, previewAndDownload } as unknown as FileDirectory,
    { holdBeforePurge } as unknown as SocietyDeletionRecords,
    { record } as unknown as AuditService,
  );
  return {
    proofs,
    findByFile,
    insert,
    remove,
    show,
    requireReady,
    discard,
    previewAndDownload,
    holdBeforePurge,
    record,
  };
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
    expect(await refused(t.proofs.set(tx, admin, due, choice(), 'proofFileId'))).toEqual([
      400,
      'VALIDATION_FAILED',
    ]);
    expect(t.record).not.toHaveBeenCalled();
  });

  it('passes on any other failure of the write', async () => {
    const t = build();
    t.insert.mockRejectedValue(new Error('connection lost'));
    await expect(t.proofs.set(tx, admin, due, choice(), 'fileId')).rejects.toThrow(
      'connection lost',
    );
  });

  it('takes a Ready proof of the due’s Institution and records it in a kind no school is shown', async () => {
    const t = build();
    await t.proofs.set(tx, admin, due, choice(), 'fileId');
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
      shown_to_school: false,
    });
    expect(t.discard).not.toHaveBeenCalled();
    expect(t.record).toHaveBeenCalledWith(
      tx,
      entry('platform_due_proof.add', {
        before: undefined,
        after: { file_id: 'file-1', shown_to_school: false },
      }),
    );
  });

  it('shows the school a new proof only when asked to', async () => {
    const t = build();
    await t.proofs.set(tx, admin, due, choice(true), 'fileId');
    expect(t.insert).toHaveBeenCalledWith(tx, expect.objectContaining({ shown_to_school: true }));
  });

  it('does not show the school a file that replaces a shown one unless asked to', async () => {
    const t = build({ ...proof('file-old'), shown_to_school: true });
    await t.proofs.set(tx, admin, due, choice(), 'fileId');
    expect(t.insert).toHaveBeenCalledWith(tx, expect.objectContaining({ shown_to_school: false }));
  });

  it('replaces the one there is, and lets its file go', async () => {
    const t = build(proof('file-old'));
    await t.proofs.set(tx, admin, due, choice(), 'fileId');
    expect(t.remove).toHaveBeenCalledWith(tx, 'proof-1');
    expect(t.discard).toHaveBeenCalledWith(tx, 'file-old');
    expect(t.remove.mock.invocationCallOrder[0]).toBeLessThan(
      t.insert.mock.invocationCallOrder[0]!,
    );
    expect(t.record).toHaveBeenCalledWith(
      tx,
      entry('platform_due_proof.replace', {
        before: { file_id: 'file-old', shown_to_school: false },
        after: { file_id: 'file-1', shown_to_school: false },
      }),
    );
  });

  it.each([
    ['nothing said', proof(), undefined],
    ['nothing said of a shown one', shownProof(), undefined],
    ['the same choice', shownProof(), true],
  ])('changes nothing for the file it already has, with %s', async (_case, current, shown) => {
    const t = build(current);
    await t.proofs.set(tx, admin, due, choice(shown), 'fileId');
    for (const write of [t.requireReady, t.insert, t.remove, t.show, t.discard, t.record]) {
      expect(write).not.toHaveBeenCalled();
    }
  });

  it('only changes who sees it for the file it already has with the other choice', async () => {
    const t = build(proof());
    await t.proofs.set(tx, admin, due, choice(true), 'fileId');
    expect(t.show).toHaveBeenCalledWith(tx, 'proof-1', true);
    expect(t.insert).not.toHaveBeenCalled();
    expect(t.discard).not.toHaveBeenCalled();
  });

  it('refuses a file that already proves another due, naming the field', async () => {
    const t = build();
    t.findByFile.mockResolvedValue(proof());
    await expect(t.proofs.set(tx, admin, due, choice(), 'proofFileId')).rejects.toMatchObject({
      options: {
        errors: [expect.objectContaining({ field: 'proofFileId', code: 'INVALID_VALUE' })],
      },
    });
    expect(t.insert).not.toHaveBeenCalled();
  });

  it('keeps the proof there is when the new file is refused', async () => {
    const t = build(proof('file-old'));
    t.requireReady.mockRejectedValue(AppException.notFound());
    expect(await refused(t.proofs.set(tx, admin, due, choice(), 'fileId'))).toEqual([
      404,
      'NOT_FOUND',
    ]);
    expect(t.remove).not.toHaveBeenCalled();
    expect(t.discard).not.toHaveBeenCalled();
  });

  it('is 409 once the Society’s data is being deleted, before anything is read', async () => {
    const t = build();
    t.holdBeforePurge.mockResolvedValue(false);
    expect(await refused(t.proofs.set(tx, admin, due, choice(), 'fileId'))).toEqual([
      409,
      'INVALID_STATE',
    ]);
    expect(t.holdBeforePurge).toHaveBeenCalledWith(tx, 'society-1');
    expect(t.insert).not.toHaveBeenCalled();
  });
});

describe('DueProofs.show', () => {
  it.each([
    [true, proof(), 'platform_due_proof.show_to_school'],
    [false, shownProof(), 'platform_due_proof.hide_from_school'],
  ])('sets it to %s and records it', async (shown, current, action) => {
    const t = build(current);
    await t.proofs.show(tx, due, shown);
    expect(t.show).toHaveBeenCalledWith(tx, 'proof-1', shown);
    expect(t.record).toHaveBeenCalledWith(
      tx,
      entry(action, {
        before: { shown_to_school: !shown },
        after: { shown_to_school: shown },
      }),
    );
  });

  it('writes nothing when it is already so, and is 404 with no proof', async () => {
    const same = build(proof());
    await same.proofs.show(tx, due, false);
    expect(same.show).not.toHaveBeenCalled();
    expect(same.record).not.toHaveBeenCalled();
    expect(await refused(build().proofs.show(tx, due, true))).toEqual([404, 'NOT_FOUND']);
  });
});

describe('DueProofs.clear and links', () => {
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

  it('gives links named after the invoice, and records that it was opened', async () => {
    const t = build(proof());
    expect(await t.proofs.links(tx, due)).toBe(links);
    expect(t.previewAndDownload).toHaveBeenCalledWith(
      tx,
      'file-1',
      15,
      'payment-proof-BNX-FY2026-27-0007',
    );
    expect(t.record).toHaveBeenCalledWith(tx, entry('platform_due_proof.open', {}));
    expect(t.discard).not.toHaveBeenCalled();
  });

  it('is 404 when the file is gone', async () => {
    const t = build(proof());
    t.previewAndDownload.mockResolvedValue(null);
    expect(await refused(t.proofs.links(tx, due))).toEqual([404, 'NOT_FOUND']);
  });

  it('gives the school links to a shown proof only, and records nothing for a private one', async () => {
    expect(await build(shownProof()).proofs.shownLinks(tx, due)).toBe(links);
    const t = build(proof());
    expect(await refused(t.proofs.shownLinks(tx, due))).toEqual([404, 'NOT_FOUND']);
    expect(t.previewAndDownload).not.toHaveBeenCalled();
    expect(t.record).not.toHaveBeenCalled();
  });

  it('says whether the school has one to open', async () => {
    expect(await build(shownProof()).proofs.isShown(tx, 'due-1')).toBe(true);
    expect(await build(proof()).proofs.isShown(tx, 'due-1')).toBe(false);
    expect(await build().proofs.isShown(tx, 'due-1')).toBe(false);
  });

  it('answers 404 for a due with no proof, and records nothing', async () => {
    const t = build();
    expect(await refused(t.proofs.clear(tx, due))).toEqual([404, 'NOT_FOUND']);
    expect(await refused(t.proofs.links(tx, due))).toEqual([404, 'NOT_FOUND']);
    expect(await refused(t.proofs.shownLinks(tx, due))).toEqual([404, 'NOT_FOUND']);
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
      shownToSchool: false,
    });
  });

  it('is null for a due with none', async () => {
    expect(await build().proofs.view(tx, 'due-1')).toBeNull();
  });
});
