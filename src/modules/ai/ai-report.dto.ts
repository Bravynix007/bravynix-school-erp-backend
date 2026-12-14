import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsString, IsUUID, Length, Max, Min } from 'class-validator';
import { DEFAULT_LIMIT, MAX_LIMIT } from '../../common/pagination/pagination.js';
import { LowerCaseUuid } from '../../common/validation/lower-case-uuid.js';
import { NotBlank } from '../../common/validation/not-blank.js';
import { VersionDto } from '../../common/validation/version.dto.js';
import { WhenPresent } from '../../common/validation/when-present.js';
import { MAX_REPORT_COMMENT, MAX_RESOLUTION_NOTE } from './ai-report.rules.js';
import { AiReportReason, AiReportStatus } from './ai.rules.js';

/** AI-04 body (API design 10.25): the answer, the child the chat was about, why, and what was wrong. */
export class ReportAnswerDto {
  @ApiProperty({ format: 'uuid', description: 'The parent’s own child, as in AI-01 to AI-03' })
  @LowerCaseUuid()
  @IsUUID()
  studentId!: string;

  @ApiProperty({
    format: 'uuid',
    description: 'An answer in today’s chat of the caller about the child',
  })
  @LowerCaseUuid()
  @IsUUID()
  messageId!: string;

  @ApiProperty({
    enum: Object.values(AiReportReason),
    description: '1 Wrong answer, 2 Suspicious or unsafe, 3 Other',
  })
  @IsInt()
  @IsIn(Object.values(AiReportReason))
  reason!: number;

  @ApiPropertyOptional({
    minLength: 1,
    maxLength: MAX_REPORT_COMMENT,
    description: 'Required when the reason is 3',
  })
  @WhenPresent()
  @IsString()
  @Length(1, MAX_REPORT_COMMENT)
  @NotBlank()
  comment?: string;
}

/** The page of a cursor list (API design 13.2), shared by AI-05 and PLT-34. */
export class AiReportsPageQueryDto {
  @ApiPropertyOptional({ description: 'The nextCursor of the previous page' })
  @IsOptional()
  @IsString()
  @Length(1, 500)
  cursor?: string;

  @ApiPropertyOptional({ minimum: 1, maximum: MAX_LIMIT, default: DEFAULT_LIMIT })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MAX_LIMIT)
  limit: number = DEFAULT_LIMIT;

  @ApiPropertyOptional({
    enum: Object.values(AiReportStatus),
    description: '1 New, 2 In review, 3 Resolved',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @IsIn(Object.values(AiReportStatus))
  reportStatus?: number;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @LowerCaseUuid()
  @IsUUID()
  institutionId?: string;
}

/** PLT-34 query: the same, and one Society. */
export class PlatformAiReportsQueryDto extends AiReportsPageQueryDto {
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @LowerCaseUuid()
  @IsUUID()
  societyId?: string;
}

/** PLT-36 body (API design 10.28). */
export class ChangeAiReportStatusDto extends VersionDto {
  @ApiProperty({
    enum: [AiReportStatus.inReview, AiReportStatus.resolved],
    description: '2 In review, 3 Resolved',
  })
  @IsInt()
  @IsIn([AiReportStatus.inReview, AiReportStatus.resolved])
  reportStatus!: number;

  @ApiPropertyOptional({
    minLength: 1,
    maxLength: MAX_RESOLUTION_NOTE,
    description: 'Required for 3, not allowed for 2',
  })
  @WhenPresent()
  @IsString()
  @Length(1, MAX_RESOLUTION_NOTE)
  @NotBlank()
  resolutionNote?: string;
}
