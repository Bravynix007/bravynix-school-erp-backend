import { ApiProperty } from '@nestjs/swagger';
import {
  IsEmail,
  IsString,
  Length,
  Matches,
  MaxLength,
  ValidateBy,
  ValidateIf,
} from 'class-validator';
import { NotBlank } from '../../common/validation/not-blank.js';
import { VersionDto } from '../../common/validation/version.dto.js';
import { printsWhole } from '../../platform/pdf/index.js';

export const MAX_RECEIPT_EMAIL = 254;
export const MAX_RECEIPT_ADDRESS = 200;

/** A number as it is printed: 6 to 20 characters of digits, spaces, brackets and hyphens, begun by `+` or `(` or a digit. */
export const PRINTED_PHONE = /^[+(]?\d[\d ()-]{4,17}\d$/;

/** `null` clears the value; a field left out is refused, so nothing is changed by forgetting it. */
const UnlessNull = () => ValidateIf((_dto, value: unknown) => value !== null);

/** Text the receipt can print: an emoji or a letter of a script it has no font for would come out as `?`. */
const Printable = () =>
  ValidateBy({
    name: 'printsWhole',
    validator: { validate: (value: unknown) => typeof value === 'string' && printsWhole(value) },
  });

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
