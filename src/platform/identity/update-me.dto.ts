import { ApiProperty } from '@nestjs/swagger';
import { IsIn, IsString } from 'class-validator';
import { SUPPORTED_LANGUAGES, type Language } from '../../common/i18n/messages.js';

/** ME-02 body (API design 10.4a). Only the language can be changed this way in V1. */
export class UpdateMeDto {
  @ApiProperty({ enum: SUPPORTED_LANGUAGES, description: 'The language of the app and of alerts' })
  @IsString()
  @IsIn(SUPPORTED_LANGUAGES)
  preferredLanguage!: Language;
}
