import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsInt,
  IsNumber,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Max,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { LowerCaseUuid } from '../../common/validation/lower-case-uuid.js';
import { NotBlank } from '../../common/validation/not-blank.js';
import { MAX_MARKS_CEILING } from './exam-paper.rules.js';
import { MAX_SHEET_LINES } from './marks-sheet.rules.js';

/** One student's mark, or Absent (API design 10.14). */
export class MarksLineDto {
  @ApiProperty({ format: 'uuid', description: 'A student on the paper’s roll that day' })
  @LowerCaseUuid()
  @IsUUID()
  studentEnrolmentId!: string;

  @ApiProperty({ description: 'Absent: no marks (`obtainedMarks` is `null`)' })
  @IsBoolean()
  isAbsent!: boolean;

  @ApiProperty({
    nullable: true,
    minimum: 0,
    maximum: MAX_MARKS_CEILING,
    example: 87.5,
    description:
      '`null` exactly when `isAbsent`; two decimals at most, up to 1,000, the most a paper is marked out of, and within the paper’s own maximum',
  })
  @ValidateIf((_line, value) => value !== null)
  @IsNumber({ maxDecimalPlaces: 2, allowNaN: false, allowInfinity: false })
  @Min(0)
  @Max(MAX_MARKS_CEILING)
  obtainedMarks!: number | null;

  @ApiPropertyOptional({ nullable: true, minLength: 1, maxLength: 255 })
  @IsOptional()
  @IsString()
  @Length(1, 255)
  @NotBlank()
  remarks?: string | null;
}

/**
 * EXM-12 body (API design 10.14): the whole roll marked so far, replacing the sheet's lines. `version` is left out on
 * the first save, which creates the Draft, and sent back after it.
 */
export class SaveMarksSheetDto {
  @ApiPropertyOptional({ minimum: 1, example: 3, description: 'Absent on the first save' })
  @IsOptional()
  @IsInt()
  @Min(1)
  version?: number;

  @ApiProperty({ type: [MarksLineDto], minItems: 1, maxItems: MAX_SHEET_LINES })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_SHEET_LINES)
  @IsObject({ each: true })
  @ValidateNested({ each: true })
  @Type(() => MarksLineDto)
  lines!: MarksLineDto[];
}
