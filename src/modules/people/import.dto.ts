import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsIn, IsInt, IsUUID } from 'class-validator';
import { LowerCaseUuid } from '../../common/validation/lower-case-uuid.js';
import { PageQueryDto } from '../../common/pagination/pagination.js';
import { WhenPresent } from '../../common/validation/when-present.js';

import { ImportType } from './import.rules.js';

/** The kinds of import: 1 Students, 2 Staff. */
export const IMPORT_TYPES = Object.values(ImportType);

/** IMP-02 body (API design 10.8): the uploaded file, what it holds and, for students, the academic year they join. */
export class StartImportDto {
  @ApiProperty({ format: 'uuid' })
  @LowerCaseUuid()
  @IsUUID()
  institutionId!: string;

  @ApiProperty({ enum: IMPORT_TYPES, description: '1 Students, 2 Staff' })
  @IsInt()
  @IsIn(IMPORT_TYPES)
  importType!: number;

  @ApiProperty({
    format: 'uuid',
    description: 'A Ready file of purpose 12 that the caller uploaded',
  })
  @LowerCaseUuid()
  @IsUUID()
  fileId!: string;

  @ApiPropertyOptional({
    format: 'uuid',
    description:
      'An active academic year of the Institution: required for students, not sent for staff',
  })
  @WhenPresent()
  @LowerCaseUuid()
  @IsUUID()
  academicYearId?: string;

  @ApiPropertyOptional({
    default: false,
    description: 'Only checks the file: reports the rows that would be skipped and adds nobody',
  })
  @WhenPresent()
  @IsBoolean()
  checkOnly?: boolean;
}

/** IMP-04 query: the Institution, and a page. */
export class ListImportsQueryDto extends PageQueryDto {
  @ApiProperty({ format: 'uuid' })
  @LowerCaseUuid()
  @IsUUID()
  institutionId!: string;
}
