import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  Max,
  Min,
} from 'class-validator';
import { IsCalendarDate } from '../../common/validation/calendar-date.js';
import { HTTPS_URL } from '../../common/validation/https-url.js';
import { LowerCaseUuid } from '../../common/validation/lower-case-uuid.js';
import { NotBlank } from '../../common/validation/not-blank.js';
import { VersionDto } from '../../common/validation/version.dto.js';
import { WhenPresent } from '../../common/validation/when-present.js';
import {
  AD_AUDIENCES,
  AD_SCOPES,
  MAX_DISPLAY_ORDER,
  MAX_TITLE,
  MAX_URL,
} from './ad-banner.rules.js';

/** ADS-01 query: the banners of one Institution and the Society's, or every one in scope. */
export class ListAdBannersQueryDto {
  @ApiPropertyOptional({
    format: 'uuid',
    description: 'Only the Society-wide banners and this Institution’s',
  })
  @IsOptional()
  @LowerCaseUuid()
  @IsUUID()
  institutionId?: string;
}

/** ADS-02 body (API design 9.10, PRD 7.14). `institutionId` is required exactly when `scope` is 2. */
export class CreateAdBannerDto {
  @ApiProperty({ enum: AD_SCOPES, description: '1 Society, 2 Institution' })
  @IsInt()
  @IsIn(AD_SCOPES)
  scope!: number;

  @ApiPropertyOptional({ format: 'uuid', nullable: true })
  @IsOptional()
  @LowerCaseUuid()
  @IsUUID()
  institutionId?: string | null;

  @ApiProperty({ minLength: 1, maxLength: MAX_TITLE })
  @IsString()
  @Length(1, MAX_TITLE)
  @NotBlank()
  title!: string;

  @ApiProperty({
    format: 'uuid',
    description:
      'A Ready purpose 11 file the caller uploaded (FIL-01, FIL-02) or imported from a link (FIL-04)',
  })
  @LowerCaseUuid()
  @IsUUID()
  imageFileId!: string;

  @ApiPropertyOptional({
    maxLength: MAX_URL,
    nullable: true,
    description: 'The address the picture was copied from, kept for reference only (https)',
  })
  @IsOptional()
  @IsString()
  @Length(1, MAX_URL)
  @Matches(HTTPS_URL)
  sourceImageUrl?: string | null;

  @ApiPropertyOptional({ maxLength: MAX_URL, nullable: true, description: 'An https address' })
  @IsOptional()
  @IsString()
  @Length(1, MAX_URL)
  @Matches(HTTPS_URL)
  linkUrl?: string | null;

  @ApiProperty({ format: 'date' })
  @IsCalendarDate()
  startDate!: string;

  @ApiProperty({ format: 'date', description: 'On or after `startDate`' })
  @IsCalendarDate()
  endDate!: string;

  @ApiPropertyOptional({
    enum: AD_AUDIENCES,
    default: 1,
    description: '1 Everyone, 2 Parents, 3 Staff',
  })
  @WhenPresent()
  @IsInt()
  @IsIn(AD_AUDIENCES)
  audience?: number;

  @ApiPropertyOptional({ minimum: 0, maximum: MAX_DISPLAY_ORDER, default: 0 })
  @WhenPresent()
  @IsInt()
  @Min(0)
  @Max(MAX_DISPLAY_ORDER)
  displayOrder?: number;
}

/** ADS-03 body: `version` and what changes; what is left out stays, a `null` link or source takes it away. */
export class UpdateAdBannerDto extends VersionDto {
  @ApiPropertyOptional({ minLength: 1, maxLength: MAX_TITLE })
  @WhenPresent()
  @IsString()
  @Length(1, MAX_TITLE)
  @NotBlank()
  title?: string;

  @ApiPropertyOptional({ format: 'uuid' })
  @WhenPresent()
  @LowerCaseUuid()
  @IsUUID()
  imageFileId?: string;

  @ApiPropertyOptional({ maxLength: MAX_URL, nullable: true })
  @IsOptional()
  @IsString()
  @Length(1, MAX_URL)
  @Matches(HTTPS_URL)
  sourceImageUrl?: string | null;

  @ApiPropertyOptional({ maxLength: MAX_URL, nullable: true })
  @IsOptional()
  @IsString()
  @Length(1, MAX_URL)
  @Matches(HTTPS_URL)
  linkUrl?: string | null;

  @ApiPropertyOptional({ format: 'date' })
  @WhenPresent()
  @IsCalendarDate()
  startDate?: string;

  @ApiPropertyOptional({ format: 'date' })
  @WhenPresent()
  @IsCalendarDate()
  endDate?: string;

  @ApiPropertyOptional({ enum: AD_AUDIENCES })
  @WhenPresent()
  @IsInt()
  @IsIn(AD_AUDIENCES)
  audience?: number;

  @ApiPropertyOptional({ minimum: 0, maximum: MAX_DISPLAY_ORDER })
  @WhenPresent()
  @IsInt()
  @Min(0)
  @Max(MAX_DISPLAY_ORDER)
  displayOrder?: number;
}
