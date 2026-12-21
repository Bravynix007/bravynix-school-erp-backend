import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsUUID } from 'class-validator';
import { PageQueryDto } from '../../common/pagination/pagination.js';
import { LowerCaseUuid } from '../../common/validation/lower-case-uuid.js';

/** FEE-06 sorts: the student's name, roll number or Admission ID (the name by default). */
export const FEE_LIST_SORT_FIELDS = ['name', 'rollNumber', 'admissionNo'] as const;

/** FEE-06 query: a class of an Institution, or one of its sections, in a year (the current one by default). */
export class FeeSummaryQueryDto extends PageQueryDto {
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

  @ApiPropertyOptional({ format: 'uuid', description: 'A section of the class' })
  @IsOptional()
  @LowerCaseUuid()
  @IsUUID()
  sectionId?: string;

  @ApiPropertyOptional({
    enum: [1, 2, 3],
    description:
      'Only the students whose account is Not paid (1), Partially paid (2) or Fully paid (3); a student no structure bills is in none. Narrows the list and its page count, not `summary`',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @IsIn([1, 2, 3])
  paymentStatus?: number;
}

/** FEE-07 query: the year of the account (the Institution's current year by default). */
export class FeeAccountQueryDto {
  @ApiPropertyOptional({
    format: 'uuid',
    description: 'An academic year of the student’s Institution; the current year when left out',
  })
  @IsOptional()
  @LowerCaseUuid()
  @IsUUID()
  academicYearId?: string;
}
