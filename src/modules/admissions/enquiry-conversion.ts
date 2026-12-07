import { HttpStatus, Injectable } from '@nestjs/common';
import { AppException } from '../../common/http/app-exception.js';
import { ErrorCode } from '../../common/http/error-codes.js';
import { Clock } from '../../common/time/clock.js';
import { AuditService } from '../../platform/audit/index.js';
import type { Tx } from '../../platform/database/index.js';
import { EnquiryRepository, type EnquiryRow } from './enquiry.repository.js';
import { EnquiryStatus, requireNotConverted } from './enquiry.rules.js';

/**
 * The link between an admitted enquiry and the student it becomes (API design 10.6, 10.29). STU-02 calls it in the
 * transaction that adds the student, so the link and the student stand or fall together.
 */
@Injectable()
export class EnquiryConversion {
  constructor(
    private readonly enquiries: EnquiryRepository,
    private readonly audit: AuditService,
    private readonly clock: Clock,
  ) {}

  /**
   * Takes the enquiry for the conversion: 404 when it is gone or not in the Institution, 422 `ENQUIRY_NOT_ADMITTED`
   * unless it is Admitted, 409 `ENQUIRY_ALREADY_CONVERTED` for a second attempt (two at once: the second waits on the row).
   */
  async take(tx: Tx, enquiryId: string, institutionId: string): Promise<EnquiryRow> {
    const row = await this.enquiries.find(tx, enquiryId, true);
    if (!row || row.status === 0 || row.institution_id !== institutionId) {
      throw AppException.notFound();
    }
    requireNotConverted(row);
    if (row.enquiry_status !== EnquiryStatus.Admitted) {
      throw new AppException(HttpStatus.UNPROCESSABLE_ENTITY, ErrorCode.ENQUIRY_NOT_ADMITTED);
    }
    return row;
  }

  /** Links the student to the enquiry taken by `take`, and audits it. */
  async link(tx: Tx, enquiry: EnquiryRow, studentId: string, by: string): Promise<void> {
    const converted = await this.enquiries.markConverted(
      tx,
      enquiry.id,
      studentId,
      this.clock.now(),
      by,
    );
    await this.audit.record(tx, {
      action: 'admission_enquiry.converted',
      institutionId: converted.institution_id,
      societyId: converted.society_id,
      entityType: 'admission_enquiry',
      entityId: converted.id,
      after: { convertedStudentId: studentId, enquiryNo: converted.enquiry_no },
    });
  }
}
