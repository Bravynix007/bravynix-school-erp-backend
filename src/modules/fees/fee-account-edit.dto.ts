import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  Length,
  Matches,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';
import { MONEY_PATTERN } from '../../common/money/money.js';
import { NotBlank } from '../../common/validation/not-blank.js';
import { VersionDto } from '../../common/validation/version.dto.js';
import { MAX_INSTALMENTS } from './fee-structure.rules.js';

/** FEE-08 body: the extra concession of the account, and why (API design "As built (Phase 7 B4)"). */
export class SetConcessionDto extends VersionDto {
  @ApiProperty({
    example: '5000.00',
    pattern: MONEY_PATTERN.source,
    description: 'At most what the lines leave to pay; 0.00 takes the concession off',
  })
  @IsString()
  @Matches(MONEY_PATTERN)
  additionalConcessionAmount!: string;

  @ApiPropertyOptional({
    maxLength: 500,
    description: 'Why; left out or `null` clears it. Never shown to a parent',
    nullable: true,
  })
  @IsOptional()
  @IsString()
  @Length(1, 500)
  @NotBlank()
  concessionNote?: string | null;
}

/** FEE-09 query: the version a client read. A DELETE has no body a generated client would send (API design 10.8). */
export class RevertConcessionQueryDto {
  @ApiProperty({ minimum: 1, example: 3 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  version!: number;
}

/** FEE-10 body: what this student is given off one category, over the structure's own discount. */
export class SetCategoryDiscountDto extends VersionDto {
  @ApiProperty({
    example: '500.00',
    pattern: MONEY_PATTERN.source,
    description:
      'At most what the category still costs after its own discount, and what the account has left to pay',
  })
  @IsString()
  @Matches(MONEY_PATTERN)
  discountAmount!: string;
}

/** One instalment of FEE-11: its number and what the student pays in it. */
export class InstalmentAmountDto {
  @ApiProperty({ minimum: 1, maximum: MAX_INSTALMENTS })
  @IsInt()
  @Min(1)
  @Max(MAX_INSTALMENTS)
  instalmentNo!: number;

  @ApiProperty({ example: '17500.00', pattern: MONEY_PATTERN.source })
  @IsString()
  @Matches(MONEY_PATTERN)
  amountDue!: string;
}

/** FEE-11 body: every instalment of the account, adding up to its total payable. The dates are the structure's. */
export class SetInstalmentsDto extends VersionDto {
  @ApiProperty({ type: [InstalmentAmountDto], minItems: 1, maxItems: MAX_INSTALMENTS })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_INSTALMENTS)
  @IsObject({ each: true })
  @ValidateNested({ each: true })
  @Type(() => InstalmentAmountDto)
  instalments!: InstalmentAmountDto[];
}
