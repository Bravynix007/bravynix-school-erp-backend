import { ApiProperty } from '@nestjs/swagger';
import { IsEmail, IsNotEmpty, IsString, MaxLength, MinLength } from 'class-validator';

/** PLT-49 body: the first Super Admin, by email and name. Unlike PLT-13, both names are required. */
export class BootstrapSuperAdminDto {
  @ApiProperty({ maxLength: 254, example: 'first.admin@example.com' })
  @IsNotEmpty()
  @IsEmail()
  @MaxLength(254)
  email!: string;

  @ApiProperty({ maxLength: 100, example: 'Asha' })
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  firstName!: string;

  @ApiProperty({ maxLength: 100, example: 'Rao' })
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  lastName!: string;
}
