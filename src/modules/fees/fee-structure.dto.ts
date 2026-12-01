import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';
import { MONEY_PATTERN } from '../../common/money/money.js';
import { IsCalendarDate } from '../../common/validation/calendar-date.js';
import { VersionDto } from '../../common/validation/version.dto.js';
import { WhenPresent } from '../../common/validation/when-present.js';
import { LowerCaseUuid } from '../../common/validation/lower-case-uuid.js';
import { NotBlank } from '../../common/validation/not-blank.js';
import { APPLY_TO_VALUES, MAX_CATEGORIES, MAX_INSTALMENTS } from './fee-structure.rules.js';

/** FEE-01 query: the structure that applies to a class, or to a section of it, in a year (the current one by default). */
export class GetFeeStructureQueryDto {
  @ApiProperty({ format: 'uuid' })
  @LowerCaseUuid()
  @IsUUID()
  institutionId!: string;

  @ApiPropertyOptional({
    format: 'uuid',
    description: 'An academic year of `institutionId`; the current year when left out',
  })
  @IsOptional()
  @LowerCaseUuid()
  @IsUUID()
  academicYearId?: string;

  @ApiProperty({ format: 'uuid' })
  @LowerCaseUuid()
  @IsUUID()
  classId!: string;

  @ApiPropertyOptional({
    format: 'uuid',
    description: 'A section of the class: its own structure, else the class’s',
  })
  @IsOptional()
  @LowerCaseUuid()
  @IsUUID()
  sectionId?: string;
}

/** One category of a structure (API design 10.17). */
export class FeeCategoryDto {
  @ApiProperty({ minLength: 1, maxLength: 60, example: 'Tuition' })
  @IsString()
  @Length(1, 60)
  @NotBlank()
  categoryName!: string;

  @ApiProperty({ example: '30000.00', pattern: MONEY_PATTERN.source })
  @IsString()
  @Matches(MONEY_PATTERN)
  amount!: string;

  @ApiPropertyOptional({
    example: '2000.00',
    pattern: MONEY_PATTERN.source,
    description: 'From 0.00 to the amount; 0.00 when left out',
  })
  @IsOptional()
  @IsString()
  @Matches(MONEY_PATTERN)
  discountAmount?: string;

  @ApiPropertyOptional({ minimum: 0, maximum: 1000, description: 'Position in the list' })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(1000)
  displayOrder?: number;
}

/** One due date of the plan (API design 10.17). */
export class FeeInstalmentDto {
  @ApiProperty({ minimum: 1, maximum: MAX_INSTALMENTS, description: '1, 2, 3 and so on, in order' })
  @IsInt()
  @Min(1)
  @Max(MAX_INSTALMENTS)
  instalmentNo!: number;

  @ApiProperty({
    format: 'date',
    example: '2026-06-15',
    description: 'Inside the academic year, later than the one before',
  })
  @IsCalendarDate()
  dueDate!: string;
}

/** FEE-02 body (API design 10.17). */
export class CreateFeeStructureDto {
  @ApiProperty({ format: 'uuid' })
  @LowerCaseUuid()
  @IsUUID()
  institutionId!: string;

  @ApiProperty({ format: 'uuid', description: 'An active academic year of the Institution' })
  @LowerCaseUuid()
  @IsUUID()
  academicYearId!: string;

  @ApiProperty({ format: 'uuid' })
  @LowerCaseUuid()
  @IsUUID()
  classId!: string;

  @ApiProperty({ enum: APPLY_TO_VALUES, example: 1, description: '1 Whole class, 2 Whole section' })
  @IsInt()
  @IsIn(APPLY_TO_VALUES)
  applyTo!: number;

  @ApiPropertyOptional({ format: 'uuid', description: 'Required for 2, not allowed for 1' })
  @IsOptional()
  @LowerCaseUuid()
  @IsUUID()
  sectionId?: string;

  @ApiProperty({ type: [FeeCategoryDto], minItems: 1, maxItems: MAX_CATEGORIES })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_CATEGORIES)
  @IsObject({ each: true })
  @ValidateNested({ each: true })
  @Type(() => FeeCategoryDto)
  categories!: FeeCategoryDto[];

  @ApiProperty({ type: [FeeInstalmentDto], minItems: 1, maxItems: MAX_INSTALMENTS })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_INSTALMENTS)
  @IsObject({ each: true })
  @ValidateNested({ each: true })
  @Type(() => FeeInstalmentDto)
  instalments!: FeeInstalmentDto[];
}

/** One category of an edited list: an existing one keeps its `id`, a new one has none. */
export class FeeCategoryUpdateDto extends FeeCategoryDto {
  @ApiPropertyOptional({
    format: 'uuid',
    description: 'The category being kept; none for a new one',
  })
  @IsOptional()
  @LowerCaseUuid()
  @IsUUID()
  id?: string;
}

/**
 * FEE-04 body (API design 10.18): an omitted list stays. `categories` and `instalments` are the whole list; a category
 * left out is removed. The class, section, year and Institution are not editable: add another structure.
 */
export class UpdateFeeStructureDto extends VersionDto {
  @ApiPropertyOptional({ type: [FeeCategoryUpdateDto], minItems: 1, maxItems: MAX_CATEGORIES })
  @WhenPresent()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_CATEGORIES)
  @IsObject({ each: true })
  @ValidateNested({ each: true })
  @Type(() => FeeCategoryUpdateDto)
  categories?: FeeCategoryUpdateDto[];

  @ApiPropertyOptional({ type: [FeeInstalmentDto], minItems: 1, maxItems: MAX_INSTALMENTS })
  @WhenPresent()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_INSTALMENTS)
  @IsObject({ each: true })
  @ValidateNested({ each: true })
  @Type(() => FeeInstalmentDto)
  instalments?: FeeInstalmentDto[];

  @ApiPropertyOptional({
    description: 'Must be true when a student under this structure has already paid',
  })
  @WhenPresent()
  @IsBoolean()
  confirmAffectsPaidAccounts?: boolean;
}
