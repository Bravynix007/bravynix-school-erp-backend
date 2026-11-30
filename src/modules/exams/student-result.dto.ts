import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsUUID } from 'class-validator';
import { LowerCaseUuid } from '../../common/validation/lower-case-uuid.js';

/** EXM-23 query: the academic year to read (the Institution's current year when left out). */
export class StudentResultsQueryDto {
  @ApiPropertyOptional({ format: 'uuid', description: 'An academic year of the student’s school' })
  @IsOptional()
  @LowerCaseUuid()
  @IsUUID()
  academicYearId?: string;
}
