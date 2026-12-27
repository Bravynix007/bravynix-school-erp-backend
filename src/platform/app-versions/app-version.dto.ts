import { ApiProperty } from '@nestjs/swagger';
import { IsString, Length, Matches } from 'class-validator';
import { HTTPS_URL } from '../../common/validation/https-url.js';
import { UnlessNull } from '../../common/validation/unless-null.js';
import { VersionDto } from '../../common/validation/version.dto.js';

export const MAX_UPDATE_URL = 500;

/** `major.minor.patch`, as the app's own version name. A build number never decides whether an app is too old. */
export const APP_VERSION = /^\d{1,4}\.\d{1,4}\.\d{1,4}$/;

/** PLT-58 body (API design 10.4l): the version read and both settings. */
export class UpdateAppVersionDto extends VersionDto {
  @ApiProperty({
    nullable: true,
    example: '1.2.0',
    description: 'Older apps must update; null forces no update',
  })
  @UnlessNull()
  @IsString()
  @Matches(APP_VERSION)
  minimumVersion!: string | null;

  @ApiProperty({
    nullable: true,
    maxLength: MAX_UPDATE_URL,
    description:
      'Where the current build is downloaded from (https); needed while an update is forced',
  })
  @UnlessNull()
  @IsString()
  @Length(1, MAX_UPDATE_URL)
  @Matches(HTTPS_URL)
  updateUrl!: string | null;
}
