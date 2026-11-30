import { ApiProperty, IntersectionType } from '@nestjs/swagger';
import { IsString, Length } from 'class-validator';
import { NotBlank } from './not-blank.js';
import { VersionDto } from './version.dto.js';

/** Why an action is taken: kept in the audit log, and shown to the people it affects where the endpoint says so. */
export class ReasonDto {
  @ApiProperty({ minLength: 1, maxLength: 500, example: 'Annual fee unpaid' })
  @IsString()
  @Length(1, 500)
  reason!: string;
}

/** The version read and why: an account block (PLT-15). */
export class VersionedReasonDto extends IntersectionType(VersionDto, ReasonDto) {}

/** The version read and a reason of 1 to 500 characters that is not blank: cancelling a marks sheet, unlocking one. */
export class VersionedNonBlankReasonDto extends VersionDto {
  @ApiProperty({ minLength: 1, maxLength: 500, example: 'Marks were entered on the wrong paper' })
  @IsString()
  @Length(1, 500)
  @NotBlank()
  reason!: string;
}

/** The version read and a stated reason of 5 to 500 characters: cancelling a due (PLT-30), voiding a session (ATT-06). */
export class VersionedStatedReasonDto extends VersionDto {
  @ApiProperty({ minLength: 5, maxLength: 500 })
  @IsString()
  @Length(5, 500)
  reason!: string;
}
