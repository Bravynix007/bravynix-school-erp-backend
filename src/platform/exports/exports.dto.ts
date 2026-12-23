import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsString, MaxLength } from 'class-validator';
import { WhenPresent } from '../../common/validation/when-present.js';

/**
 * PLT-38 body. A legal export (`includesSensitive`) carries the Aadhaar numbers and the reported chats, and needs a
 * reason of 10 to 500 characters, which is audited (SDD 13.4); an ordinary export takes no reason.
 */
export class StartExportDto {
  @ApiPropertyOptional({ default: false })
  @WhenPresent()
  @IsBoolean()
  includesSensitive?: boolean;

  @ApiPropertyOptional({
    minLength: 10,
    maxLength: 500,
    description: 'Required with includesSensitive',
    example: 'Court order 41/2026 asks for the full student records',
  })
  @WhenPresent()
  @IsString()
  @MaxLength(500)
  reason?: string;
}
