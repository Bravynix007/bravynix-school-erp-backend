import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayUnique,
  IsArray,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  MaxLength,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { LowerCaseUuid } from '../../common/validation/lower-case-uuid.js';
import { NotBlank } from '../../common/validation/not-blank.js';
import { VersionDto } from '../../common/validation/version.dto.js';

/** An Institution scheduled for deletion without an export, and why. */
export class SkippedExportDto {
  @ApiProperty({ format: 'uuid' })
  @LowerCaseUuid()
  @IsUUID()
  institutionId!: string;

  @ApiProperty({ minLength: 1, maxLength: 500, example: 'The school does not want a copy' })
  @IsString()
  @Length(1, 500)
  @NotBlank()
  reason!: string;
}

/** PLT-62 body (API design 10.4m). */
export class ScheduleDeletionDto extends VersionDto {
  @ApiProperty({ description: 'The Society’s name, typed to confirm; case does not matter' })
  @IsString()
  @MinLength(1)
  @MaxLength(255)
  confirmName!: string;

  @ApiProperty({
    example: '482913',
    description: 'A fresh code from the Super Admin’s authenticator',
  })
  @IsString()
  @Matches(/^\d{6}$/)
  totpCode!: string;

  @ApiPropertyOptional({ type: [SkippedExportDto] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(100)
  @ArrayUnique((entry: SkippedExportDto) => entry?.institutionId)
  @IsObject({ each: true })
  @ValidateNested({ each: true })
  @Type(() => SkippedExportDto)
  skippedExports?: SkippedExportDto[];
}
