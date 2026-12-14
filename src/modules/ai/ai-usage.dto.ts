import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsIn, IsInt, IsOptional, IsUUID, Matches, Max, Min } from 'class-validator';
import { PageQueryDto } from '../../common/pagination/pagination.js';
import { LowerCaseUuid } from '../../common/validation/lower-case-uuid.js';
import { VersionDto } from '../../common/validation/version.dto.js';
import { WhenPresent } from '../../common/validation/when-present.js';

/** The most questions a month's cap may allow (DDD 9.11). */
export const MAX_MONTHLY_QUESTION_CAP = 1_000_000;

export const AI_USAGE_SORT_FIELDS = ['questionsThisMonth', 'capUsedPercent'] as const;
export type AiUsageSortField = (typeof AI_USAGE_SORT_FIELDS)[number];

/** PLT-46 query (API design 10.28a); `sort` names one field and is always descending. */
export class AiUsageQueryDto extends PageQueryDto {
  @ApiPropertyOptional({ example: '2026-12', description: 'Default: this month in India time' })
  @IsOptional()
  @Matches(/^\d{4}-(0[1-9]|1[0-2])$/)
  month?: string;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @LowerCaseUuid()
  @IsUUID()
  societyId?: string;

  @ApiPropertyOptional({
    enum: AI_USAGE_SORT_FIELDS,
    default: 'questionsThisMonth',
    description: 'Always the largest first',
  })
  @IsOptional()
  @IsIn(AI_USAGE_SORT_FIELDS)
  override sort?: AiUsageSortField = undefined;
}

/** PLT-47 body (API design 10.28a): the version read, and at least one of the two settings. */
export class UpdateAiSettingsDto extends VersionDto {
  @ApiPropertyOptional({
    description: 'Off: the school’s students and parents get 403 AI_DISABLED',
  })
  @WhenPresent()
  @IsBoolean()
  aiEnabled?: boolean;

  @ApiPropertyOptional({
    nullable: true,
    minimum: 0,
    maximum: MAX_MONTHLY_QUESTION_CAP,
    description: 'Answered questions a month; null is the platform default; 0 stops the assistant',
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(MAX_MONTHLY_QUESTION_CAP)
  monthlyQuestionCap?: number | null;
}
