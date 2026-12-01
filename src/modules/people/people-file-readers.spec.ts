import type { Principal } from '../../common/auth/access-token-verifier.js';
import type { Tx } from '../../platform/database/index.js';
import type { ChildAccess } from './child-access.js';
import type { DocumentRepository } from './document.repository.js';
import { PeopleFileReaders } from './people-file-readers.js';
import type { StaffRepository } from './staff.repository.js';
import type { StudentClassroomService } from './student-classroom.service.js';
import type { StudentRepository, StudentRow } from './student.repository.js';

const tx = {} as Tx;

const student = { id: 'stu-1', institution_id: 'ins-1', status: 1 } as StudentRow;

function build(own = true, photoOf: StudentRow | null = student) {
  const isOwnFile = vi.fn<DocumentRepository['isOwnFile']>().mockResolvedValue(own);
  const isOwnPhoto = vi.fn<StaffRepository['isOwnPhoto']>().mockResolvedValue(own);
  const findByPhoto = vi
    .fn<StudentRepository['findByPhoto']>()
    .mockResolvedValue(photoOf ?? undefined);
  const teachesStudent = vi.fn<StudentClassroomService['teachesStudent']>().mockResolvedValue(own);
  const studentOfFile = vi.fn<DocumentRepository['studentOfFile']>().mockResolvedValue('stu-1');
  const ofRecord = vi.fn<ChildAccess['ofRecord']>().mockImplementation(async (_principal, find) => {
    await find(tx);
    return { institutionId: 'ins-1', societyId: 'soc-1', tenant: { childIds: ['stu-1'] } };
  });
  return {
    readers: new PeopleFileReaders(
      { isOwnFile, studentOfFile } as unknown as DocumentRepository,
      { ofRecord } as unknown as ChildAccess,
      { isOwnPhoto } as unknown as StaffRepository,
      { findByPhoto } as unknown as StudentRepository,
      { teachesStudent } as unknown as StudentClassroomService,
    ),
    isOwnFile,
    isOwnPhoto,
    findByPhoto,
    teachesStudent,
    studentOfFile,
    ofRecord,
  };
}

describe('PeopleFileReaders', () => {
  it('lets a person open the file of their own staff document', async () => {
    const t = build();
    expect(await t.readers.mayOpen(tx, 'user-1', { id: 'file-1', purpose: 6 })).toBe(true);
    expect(t.isOwnFile).toHaveBeenCalledWith(tx, 'file-1', 'user-1');
  });

  it('refuses a file that is not of one of their own active documents', async () => {
    expect(await build(false).readers.mayOpen(tx, 'user-1', { id: 'file-1', purpose: 6 })).toBe(
      false,
    );
  });

  it.each([5, 10, 12])(
    'refuses a file of purpose %s without asking about any record',
    async (purpose) => {
      const t = build();
      expect(await t.readers.mayOpen(tx, 'user-1', { id: 'file-1', purpose })).toBe(false);
      expect(t.isOwnFile).not.toHaveBeenCalled();
      expect(t.isOwnPhoto).not.toHaveBeenCalled();
      expect(t.findByPhoto).not.toHaveBeenCalled();
    },
  );

  it('lets a staff member open the photo of their own record, and no other', async () => {
    const t = build();
    expect(await t.readers.mayOpen(tx, 'user-1', { id: 'file-1', purpose: 4 })).toBe(true);
    expect(t.isOwnPhoto).toHaveBeenCalledWith(tx, 'file-1', 'user-1');
    expect(t.isOwnFile).not.toHaveBeenCalled();
    expect(await build(false).readers.mayOpen(tx, 'user-1', { id: 'file-1', purpose: 4 })).toBe(
      false,
    );
  });

  it('lets a teacher open the photo of a student they teach this year, and no other', async () => {
    const t = build();
    expect(await t.readers.mayOpen(tx, 'user-1', { id: 'file-1', purpose: 3 })).toBe(true);
    expect(t.findByPhoto).toHaveBeenCalledWith(tx, 'file-1');
    expect(t.teachesStudent).toHaveBeenCalledWith(tx, 'user-1', student);
    expect(await build(false).readers.mayOpen(tx, 'user-1', { id: 'file-1', purpose: 3 })).toBe(
      false,
    );
  });

  it('refuses a student photo file that is no student’s photo', async () => {
    const t = build(true, null);
    expect(await t.readers.mayOpen(tx, 'user-1', { id: 'file-1', purpose: 3 })).toBe(false);
    expect(t.teachesStudent).not.toHaveBeenCalled();
  });

  it('gives a parent the tenant of the child the file belongs to, found through the documents', async () => {
    const t = build();
    const principal = { personId: 'user-1', roleCode: 5 } as Principal;
    await expect(t.readers.parentTenant(principal, 'file-1')).resolves.toEqual({
      childIds: ['stu-1'],
    });
    expect(t.ofRecord).toHaveBeenCalledWith(principal, expect.any(Function));
    expect(t.studentOfFile).toHaveBeenCalledWith(tx, 'file-1');
  });
});
