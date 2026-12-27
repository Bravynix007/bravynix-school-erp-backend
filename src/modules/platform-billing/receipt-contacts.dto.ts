import { ApiProperty } from '@nestjs/swagger';
import { IsEmail, IsString, Length, Matches, MaxLength } from 'class-validator';
import { NotBlank } from '../../common/validation/not-blank.js';
import { UnlessNull } from '../../common/validation/unless-null.js';
import { VersionDto } from '../../common/validation/version.dto.js';
import { PRINTED_PHONE, Printable } from '../../platform/pdf/index.js';

export const MAX_RECEIPT_EMAIL = 254;
export const MAX_RECEIPT_ADDRESS = 200;

/** PLT-75 body (API design 10.22c): the version read and all three details. */
export class UpdateReceiptContactsDto extends VersionDto {
  @ApiProperty({ maxLength: MAX_RECEIPT_EMAIL, example: 'support@bravynix.com' })
  @IsString()
  // The receipt's fonts draw the part before the @ only in Latin letters.
  @IsEmail({ allow_utf8_local_part: false })
  @MaxLength(MAX_RECEIPT_EMAIL)
  email!: string;

  @ApiProperty({ nullable: true, example: '+91 00000 00000', description: 'Null prints no number' })
  @UnlessNull()
  @IsString()
  @Matches(PRINTED_PHONE)
  phone!: string | null;

  @ApiProperty({
    nullable: true,
    maxLength: MAX_RECEIPT_ADDRESS,
    description: 'Null prints no address',
  })
  @UnlessNull()
  @IsString()
  @Length(1, MAX_RECEIPT_ADDRESS)
  @NotBlank()
  @Printable()
  address!: string | null;
}
