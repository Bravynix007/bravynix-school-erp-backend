import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsUUID } from 'class-validator';
import { LowerCaseUuid } from '../../common/validation/lower-case-uuid.js';

/** HOME-01 query: the Institution an Owner, an Admin or a teacher is looking at, or the child a parent is (API design 10.27). */
export class HomeQueryDto {
  @ApiPropertyOptional({
    format: 'uuid',
    description: 'The Institution the home screen is for (Owner, Admin and teacher)',
  })
  @IsOptional()
  @LowerCaseUuid()
  @IsUUID()
  institutionId?: string;

  @ApiPropertyOptional({
    format: 'uuid',
    description: 'The child the home screen is for (parent)',
  })
  @IsOptional()
  @LowerCaseUuid()
  @IsUUID()
  studentId?: string;
}
