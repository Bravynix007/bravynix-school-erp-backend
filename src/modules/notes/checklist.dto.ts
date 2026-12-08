import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsString, Length } from 'class-validator';
import { NotBlank } from '../../common/validation/not-blank.js';
import { WhenPresent } from '../../common/validation/when-present.js';
import { MAX_CHECKLIST_ITEMS, MAX_CHECKLIST_TITLE, MAX_ITEM_TEXT } from './notes.rules.js';

/** CHK-02 body (API design 9.10): a title and the points, in the order they are shown. */
export class CreateChecklistDto {
  @ApiProperty({ minLength: 1, maxLength: MAX_CHECKLIST_TITLE })
  @IsString()
  @Length(1, MAX_CHECKLIST_TITLE)
  @NotBlank()
  title!: string;

  @ApiProperty({
    type: [String],
    minItems: 1,
    maxItems: MAX_CHECKLIST_ITEMS,
    description: 'The text of each item, 1 to 500 characters',
  })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_CHECKLIST_ITEMS)
  @IsString({ each: true })
  @Length(1, MAX_ITEM_TEXT, { each: true })
  @NotBlank({ each: true })
  items!: string[];
}

/** CHK-04 body: a new title. */
export class RenameChecklistDto {
  @ApiProperty({ minLength: 1, maxLength: MAX_CHECKLIST_TITLE })
  @IsString()
  @Length(1, MAX_CHECKLIST_TITLE)
  @NotBlank()
  title!: string;
}

/** CHK-06 body: one more item at the end. */
export class AddChecklistItemDto {
  @ApiProperty({ minLength: 1, maxLength: MAX_ITEM_TEXT })
  @IsString()
  @Length(1, MAX_ITEM_TEXT)
  @NotBlank()
  text!: string;
}

/** CHK-07 body: tick or untick an item, or change its text; what is left out stays. */
export class UpdateChecklistItemDto {
  @ApiPropertyOptional()
  @WhenPresent()
  @IsBoolean()
  isDone?: boolean;

  @ApiPropertyOptional({ minLength: 1, maxLength: MAX_ITEM_TEXT })
  @WhenPresent()
  @IsString()
  @Length(1, MAX_ITEM_TEXT)
  @NotBlank()
  text?: string;
}
