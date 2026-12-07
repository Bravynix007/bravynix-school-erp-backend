import { ApiProperty } from '@nestjs/swagger';
import { IsIn, IsInt, IsString, IsUUID, Length, Max, Min } from 'class-validator';
import { NotBlank } from '../../common/validation/not-blank.js';
import { UPLOAD_PURPOSE_CODES } from './file-purposes.js';

/** FIL-01 body (API design 15.1). The size is checked against the 5 MB limit by the service, so it is a 413. */
export class RequestUploadDto {
  @ApiProperty({
    enum: UPLOAD_PURPOSE_CODES,
    description: 'DDD 16.2: 3 Student photo ... 12 Import CSV',
  })
  @IsInt()
  @IsIn(UPLOAD_PURPOSE_CODES)
  purpose!: number;

  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  institutionId!: string;

  @ApiProperty({ example: 'image/jpeg' })
  @IsString()
  @Length(1, 100)
  contentType!: string;

  @ApiProperty({ minimum: 1, example: 184_320 })
  @IsInt()
  @Min(1)
  @Max(2_147_483_647)
  sizeBytes!: number;

  @ApiProperty({ minLength: 1, maxLength: 255, example: 'admission-form.pdf' })
  @IsString()
  @Length(1, 255)
  fileName!: string;
}

/**
 * FIL-04 body (API design 18.4): the Institution the picture is for and the address to copy it from. The address is judged
 * by the fence, whose rule 1 answers 422 `URL_NOT_ALLOWED` for one that is too long, so this only bounds the body.
 */
export class ImportFromUrlDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  institutionId!: string;

  @ApiProperty({ example: 'https://example.com/banner.jpg', maxLength: 2048 })
  @IsString()
  @Length(1, 8192)
  @NotBlank()
  url!: string;
}
