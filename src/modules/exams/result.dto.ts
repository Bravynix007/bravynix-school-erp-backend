import { ApiProperty } from '@nestjs/swagger';
import { IsUUID } from 'class-validator';
import { LowerCaseUuid } from '../../common/validation/lower-case-uuid.js';

/** EXM-19 and EXM-20 query: the section whose result is read. */
export class SectionResultQueryDto {
  @ApiProperty({ format: 'uuid', description: 'The section whose students’ results are read' })
  @LowerCaseUuid()
  @IsUUID()
  sectionId!: string;
}
