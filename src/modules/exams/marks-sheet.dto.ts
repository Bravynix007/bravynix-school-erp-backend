import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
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
import { VersionDto } from '../../common/validation/version.dto.js';
import { LowerCaseUuid } from '../../common/validation/lower-case-uuid.js';
import { NotBlank } from '../../common/validation/not-blank.js';
import { MAX_MARKS_CEILING } from './exam-paper.rules.js';
import { MAX_SHEET_LINES } from './marks-sheet.rules.js';

/** A mark, or Absent: what a line of a sheet and a paper of one student's marks say (API design 10.14). */
class MarkDto {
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

/** One student's mark, or Absent (API design 10.14). */
export class MarksLineDto extends MarkDto {
  @ApiProperty({ format: 'uuid', description: 'A student on the paper’s roll that day' })
  @LowerCaseUuid()
  @IsUUID()
  studentEnrolmentId!: string;
}

/** One paper's mark of the student a request is about (EXM-18). */
export class StudentMarkDto extends MarkDto {
  @ApiProperty({ format: 'uuid', description: 'An active paper of the exam' })
  @LowerCaseUuid()
  @IsUUID()
  examPaperId!: string;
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

/** The states a list of sheets may be asked for: Cancelled sheets are not listed (a cancelled sheet frees its paper). */
export const LISTED_SHEET_STATUSES = [1, 2, 3] as const;

/**
 * EXM-17 query (API design 10.15): an Institution, one of its academic years (the current year when left out), the state
 * (2 Submitted, "to verify", when left out) and optionally one exam. A query value is a string, so `status` takes the number
 * transform.
 */
export class ListMarksSheetsQueryDto {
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

  @ApiPropertyOptional({
    enum: LISTED_SHEET_STATUSES,
    description: '1 Draft, 2 Submitted (to verify; the default), 3 Locked',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @IsIn(LISTED_SHEET_STATUSES)
  status?: (typeof LISTED_SHEET_STATUSES)[number];

  @ApiPropertyOptional({ format: 'uuid', description: 'Only the papers of this exam' })
  @IsOptional()
  @LowerCaseUuid()
  @IsUUID()
  examId?: string;
}

/** EXM-16 body (API design 10.15): the version read and why the sheet is cancelled, 1 to 500 characters. */
export class CancelMarksSheetDto extends VersionDto {
  @ApiProperty({ minLength: 1, maxLength: 500, example: 'Marks were entered on the wrong paper' })
  @IsString()
  @Length(1, 500)
  @NotBlank()
  reason!: string;
}

/** EXM-24 body (API design 10.15): the version read and why the Locked sheet is unlocked, 1 to 500 characters. */
export class UnlockMarksSheetDto extends VersionDto {
  @ApiProperty({
    minLength: 1,
    maxLength: 500,
    example: 'A mark was entered against the wrong student',
  })
  @IsString()
  @Length(1, 500)
  @NotBlank()
  reason!: string;
}

/** The most papers one student's marks name: an exam has far fewer. */
export const MAX_STUDENT_MARKS = 50;

/** EXM-18 body (API design 10.15): the student's mark on each paper named, one at a time, as a save of that line. */
export class SaveStudentMarksDto {
  @ApiProperty({ type: [StudentMarkDto], minItems: 1, maxItems: MAX_STUDENT_MARKS })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_STUDENT_MARKS)
  @IsObject({ each: true })
  @ValidateNested({ each: true })
  @Type(() => StudentMarkDto)
  marks!: StudentMarkDto[];
}
