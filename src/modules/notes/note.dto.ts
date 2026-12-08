import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsOptional, IsString, Length } from 'class-validator';
import { NotBlank } from '../../common/validation/not-blank.js';
import { WhenPresent } from '../../common/validation/when-present.js';
import { MAX_NOTE_CONTENT, MAX_NOTE_TITLE } from './notes.rules.js';

/** NOTE-02 body (API design 9.10): the content is required, the title is not. */
export class CreateNoteDto {
  @ApiPropertyOptional({ maxLength: MAX_NOTE_TITLE, nullable: true })
  @IsOptional()
  @IsString()
  @Length(1, MAX_NOTE_TITLE)
  @NotBlank()
  title?: string | null;

  @ApiProperty({ minLength: 1, maxLength: MAX_NOTE_CONTENT })
  @IsString()
  @Length(1, MAX_NOTE_CONTENT)
  @NotBlank()
  content!: string;

  @ApiPropertyOptional({ default: false })
  @WhenPresent()
  @IsBoolean()
  isPinned?: boolean;
}

/** NOTE-03 body: what is sent changes, and what is left out stays. A `null` title takes the title away. */
export class UpdateNoteDto {
  @ApiPropertyOptional({ maxLength: MAX_NOTE_TITLE, nullable: true })
  @IsOptional()
  @IsString()
  @Length(1, MAX_NOTE_TITLE)
  @NotBlank()
  title?: string | null;

  @ApiPropertyOptional({ minLength: 1, maxLength: MAX_NOTE_CONTENT })
  @WhenPresent()
  @IsString()
  @Length(1, MAX_NOTE_CONTENT)
  @NotBlank()
  content?: string;

  @ApiPropertyOptional()
  @WhenPresent()
  @IsBoolean()
  isPinned?: boolean;
}
