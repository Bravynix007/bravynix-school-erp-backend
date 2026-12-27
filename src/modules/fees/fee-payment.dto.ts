import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsInt, IsOptional, IsString, IsUUID, Length, Matches } from 'class-validator';
import { MONEY_PATTERN } from '../../common/money/money.js';
import { IsCalendarDate } from '../../common/validation/calendar-date.js';
import { LowerCaseUuid } from '../../common/validation/lower-case-uuid.js';
import { NotBlank } from '../../common/validation/not-blank.js';
import { PAYMENT_MODES } from '../../common/money/payment-modes.js';

/** FEE-12 body: one payment against a student's account (API design 10.20). */
export class RecordPaymentDto {
  @ApiProperty({
    example: '12000.00',
    pattern: MONEY_PATTERN.source,
    description: 'More than 0.00 and at most the balance',
  })
  @IsString()
  @Matches(MONEY_PATTERN)
  amount!: string;

  @ApiProperty({
    example: '2026-06-10',
    description: 'Not in the future, not before the academic year starts',
  })
  @IsCalendarDate()
  paidDate!: string;

  @ApiProperty({ enum: PAYMENT_MODES, description: '1 Cash, 2 Bank transfer, 3 UPI, 4 Cheque' })
  @IsInt()
  @IsIn(PAYMENT_MODES)
  paymentMode!: number;

  @ApiPropertyOptional({
    maxLength: 100,
    description: 'The transaction ID or cheque number; required for modes 2, 3 and 4',
  })
  @IsOptional()
  @IsString()
  @Length(1, 100)
  @NotBlank()
  referenceNo?: string;

  @ApiPropertyOptional({ maxLength: 500, description: 'The admin’s note; never shown to a parent' })
  @IsOptional()
  @IsString()
  @Length(1, 500)
  @NotBlank()
  note?: string;

  @ApiPropertyOptional({ format: 'uuid', description: 'A Ready file of purpose 7, Payment proof' })
  @IsOptional()
  @LowerCaseUuid()
  @IsUUID()
  proofFileId?: string;
}

/** FEE-14 body: why the receipt is cancelled. It is kept with the receipt and never shown to a parent. */
export class CancelReceiptDto {
  @ApiProperty({ minLength: 5, maxLength: 500, example: 'Cheque bounced' })
  @IsString()
  @Length(5, 500)
  @NotBlank()
  reason!: string;
}
