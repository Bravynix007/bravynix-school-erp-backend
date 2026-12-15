import { ApiProperty } from '@nestjs/swagger';
import { IsUUID, ValidateIf } from 'class-validator';
import { LowerCaseUuid } from '../../common/validation/lower-case-uuid.js';

/** PLT-48 and INS-11 body: the logo to show, or `null` to take it off. */
export class SetLogoDto {
  @ApiProperty({
    format: 'uuid',
    nullable: true,
    description:
      'A Ready file of the logo purpose (1 for a Society, 2 for an Institution) of the same Society and Institution; `null` takes the logo off',
  })
  @LowerCaseUuid()
  @ValidateIf((_dto, value: unknown) => value !== null)
  @IsUUID()
  logoFileId!: string | null;
}
