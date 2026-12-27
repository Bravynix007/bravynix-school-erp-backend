import { ApiProperty } from '@nestjs/swagger';
import { IsBoolean, IsInt, IsString, Length, Matches, Min } from 'class-validator';
import { NotBlank } from '../../common/validation/not-blank.js';
import { UnlessNull } from '../../common/validation/unless-null.js';
import { PRINTED_PHONE, Printable } from '../../platform/pdf/index.js';

export const MAX_SCHOOL_ADDRESS = 300;

/** FEE-18 body (API design 10.21a): the whole choice, as it would be saved. */
export class FeeReceiptChoicesDto {
  @ApiProperty()
  @IsBoolean()
  showLogo!: boolean;

  @ApiProperty()
  @IsBoolean()
  showAddress!: boolean;

  @ApiProperty({
    nullable: true,
    maxLength: MAX_SCHOOL_ADDRESS,
    description: 'Null prints the address of the school’s profile',
  })
  @UnlessNull()
  @IsString()
  @Length(1, MAX_SCHOOL_ADDRESS)
  @NotBlank()
  @Printable()
  address!: string | null;

  @ApiProperty()
  @IsBoolean()
  showPhone!: boolean;

  @ApiProperty({
    nullable: true,
    example: '+91 00000 00000',
    description: 'Null prints the phone number of the school’s profile',
  })
  @UnlessNull()
  @IsString()
  @Matches(PRINTED_PHONE)
  phone!: string | null;
}

/** FEE-17 body: the choice, and the version read (0 while none has been saved). */
export class UpdateFeeReceiptSettingsDto extends FeeReceiptChoicesDto {
  @ApiProperty({ minimum: 0, example: 1 })
  @IsInt()
  @Min(0)
  version!: number;
}
