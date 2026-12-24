import { ApiProperty, PickType } from '@nestjs/swagger';
import { IsIn, IsInt, IsString, Length } from 'class-validator';
import { PageQueryDto } from '../../common/pagination/pagination.js';
import { NotBlank } from '../../common/validation/not-blank.js';
import { PLATFORM_AUDIENCES } from './platform-message.rules.js';

/** PLT-55 body (API design 10.4h). */
export class SendPlatformMessageDto {
  @ApiProperty({
    enum: PLATFORM_AUDIENCES,
    description: '1 Society Owners, 2 all staff, 3 everyone including parents',
  })
  @IsInt()
  @IsIn(PLATFORM_AUDIENCES)
  audienceType!: number;

  @ApiProperty({ minLength: 1, maxLength: 100 })
  @IsString()
  @Length(1, 100)
  @NotBlank()
  title!: string;

  @ApiProperty({ minLength: 1, maxLength: 1000 })
  @IsString()
  @Length(1, 1000)
  @NotBlank()
  body!: string;
}

/** PLT-56 query: page mode (API design 13.1), newest first and nothing to sort or search by. */
export class ListPlatformMessagesQueryDto extends PickType(PageQueryDto, [
  'page',
  'limit',
] as const) {}
