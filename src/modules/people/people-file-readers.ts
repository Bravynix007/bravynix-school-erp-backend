import { Injectable } from '@nestjs/common';
import type { Principal } from '../../common/auth/access-token-verifier.js';
import type { TenantContext, Tx } from '../../platform/database/index.js';
import { FilePurpose, FileReaders, type FileToOpen } from '../../platform/files/index.js';
import { ChildAccess } from './child-access.js';
import { DocumentRepository } from './document.repository.js';
import { StaffRepository } from './staff.repository.js';
import { StudentClassroomService } from './student-classroom.service.js';
import { StudentRepository } from './student.repository.js';

/**
 * What People tells Files about who may open a file (`FileReaders`, API design 15.2): a staff member opens the file of
 * one of their own documents (purpose 6), so long as the document and their record are both active, the photo of their
 * own active record (purpose 4), and the photo of a student they lead or teach this year (purpose 3), as STU-03 shows
 * them that student. Every other purpose, and every other file, is refused here; the Owners and Admins of the Institution never get this far. A parent
 * opens the photo or a document of a child they guard, which `parentTenant` finds and checks (`ChildAccess`).
 */
@Injectable()
export class PeopleFileReaders extends FileReaders {
  constructor(
    private readonly documents: DocumentRepository,
    private readonly children: ChildAccess,
    private readonly staff: StaffRepository,
    private readonly students: StudentRepository,
    private readonly classroom: StudentClassroomService,
  ) {
    super();
  }

  async mayOpen(tx: Tx, personId: string, file: FileToOpen): Promise<boolean> {
    switch (file.purpose) {
      case FilePurpose.StaffDocument:
        return this.documents.isOwnFile(tx, file.id, personId);
      case FilePurpose.StaffPhoto:
        return this.staff.isOwnPhoto(tx, file.id, personId);
      case FilePurpose.StudentPhoto: {
        const student = await this.students.findByPhoto(tx, file.id);
        return student !== undefined && this.classroom.teachesStudent(tx, personId, student);
      }
      default:
        return false;
    }
  }

  async parentTenant(principal: Principal, fileId: string): Promise<TenantContext> {
    const context = await this.children.ofRecord(principal, (tx) =>
      this.documents.studentOfFile(tx, fileId),
    );
    return context.tenant;
  }
}
