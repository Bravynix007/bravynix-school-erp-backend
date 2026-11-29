import { ApiProperty } from '@nestjs/swagger';
import { IsString, IsUUID, Length } from 'class-validator';
import { LowerCaseUuid } from '../../common/validation/lower-case-uuid.js';
import { NotBlank } from '../../common/validation/not-blank.js';

/** The longest reason a withdrawal may give (DDD 9.7: `withdraw_reason` varchar(500)). */
export const MAX_WITHDRAW_REASON = 500;

/** EXM-21 body: the section whose result is published. */
export class PublishResultDto {
  @ApiProperty({ format: 'uuid' })
  @LowerCaseUuid()
  @IsUUID()
  sectionId!: string;
}

/** EXM-22 body: why the result is withdrawn. */
export class WithdrawResultDto {
  @ApiProperty({ minLength: 1, maxLength: MAX_WITHDRAW_REASON })
  @IsString()
  @Length(1, MAX_WITHDRAW_REASON)
  @NotBlank()
  reason!: string;
}
