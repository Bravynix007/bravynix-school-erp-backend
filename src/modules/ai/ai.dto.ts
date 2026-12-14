import { ApiProperty } from '@nestjs/swagger';
import { IsUUID } from 'class-validator';
import { LowerCaseUuid } from '../../common/validation/lower-case-uuid.js';

/** AI-01 and AI-02 query: the child the assistant is asked about (API design 10.23a). */
export class AiChildQueryDto {
  @ApiProperty({ format: 'uuid', description: 'The parent’s own child' })
  @LowerCaseUuid()
  @IsUUID()
  studentId!: string;
}
