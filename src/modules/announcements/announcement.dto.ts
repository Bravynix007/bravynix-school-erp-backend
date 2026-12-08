import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsInt, IsOptional, IsString, IsUUID, Length } from 'class-validator';
import { LowerCaseUuid } from '../../common/validation/lower-case-uuid.js';
import { NotBlank } from '../../common/validation/not-blank.js';
import { AUDIENCE_TYPES } from './announcement.rules.js';

/** ANN-01 body (API design 10.23). The target ID is the one the audience type needs and no other. */
export class SendAnnouncementDto {
  @ApiProperty({
    enum: AUDIENCE_TYPES,
    description:
      '1 All, 2 Only teachers, 3 Only students, 4 Students of one section, 5 One student, 6 One staff member',
  })
  @IsInt()
  @IsIn(AUDIENCE_TYPES)
  audienceType!: number;

  @ApiPropertyOptional({
    format: 'uuid',
    nullable: true,
    description:
      'The Institution of types 1 to 3 (an Owner may send `null` for every Institution); for 4 to 6 it is worked out from the target and, when given, must match it',
  })
  @IsOptional()
  @LowerCaseUuid()
  @IsUUID()
  institutionId?: string | null;

  @ApiPropertyOptional({ format: 'uuid', description: 'Type 4' })
  @IsOptional()
  @LowerCaseUuid()
  @IsUUID()
  targetSectionId?: string;

  @ApiPropertyOptional({ format: 'uuid', description: 'Type 5' })
  @IsOptional()
  @LowerCaseUuid()
  @IsUUID()
  targetStudentId?: string;

  @ApiPropertyOptional({ format: 'uuid', description: 'Type 6' })
  @IsOptional()
  @LowerCaseUuid()
  @IsUUID()
  targetStaffMemberId?: string;

  @ApiProperty({ minLength: 1, maxLength: 100 })
  @IsString()
  @Length(1, 100)
  @NotBlank()
  title!: string;

  @ApiProperty({ minLength: 1, maxLength: 1000 })
  @IsString()
  @Length(1, 1000)
  @NotBlank()
  body!: string;
}
