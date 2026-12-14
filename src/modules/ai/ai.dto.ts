import { ApiProperty } from '@nestjs/swagger';
import { IsString, IsUUID, Length } from 'class-validator';
import { LowerCaseUuid } from '../../common/validation/lower-case-uuid.js';
import { NotBlank } from '../../common/validation/not-blank.js';
import { MAX_QUESTION_LENGTH } from './ai.rules.js';

/** AI-01 and AI-02 query: the child the assistant is asked about (API design 10.23a). */
export class AiChildQueryDto {
  @ApiProperty({ format: 'uuid', description: 'The parent’s own child' })
  @LowerCaseUuid()
  @IsUUID()
  studentId!: string;
}

/** AI-03 body: the question and the child it is about (API design 10.24). */
export class AskQuestionDto {
  @ApiProperty({ format: 'uuid', description: 'The parent’s own child' })
  @LowerCaseUuid()
  @IsUUID()
  studentId!: string;

  @ApiProperty({ minLength: 1, maxLength: MAX_QUESTION_LENGTH, example: 'How is my attendance?' })
  @IsString()
  @Length(1, MAX_QUESTION_LENGTH)
  @NotBlank()
  message!: string;
}
