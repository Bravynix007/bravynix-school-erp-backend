import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, IsString, IsUUID, Length, Matches, Max, Min } from 'class-validator';
import { DEFAULT_LIMIT, MAX_LIMIT } from '../../common/pagination/pagination.js';
import { IsCalendarDate } from '../../common/validation/calendar-date.js';
import { LowerCaseUuid } from '../../common/validation/lower-case-uuid.js';

/** `area.verb`, as `AuditService` writes it (DDD 9.12). */
const ACTION = /^[a-z][a-z0-9_]*(\.[a-z0-9_]+)+$/;

/**
 * What a page of the audit log can be narrowed by, for the Owner (AUD-01) and the Super Admin (PLT-37). Query values
 * are strings, so the number takes its transform. A filter left out narrows nothing.
 */
export class AuditLogFilterDto {
  @ApiPropertyOptional({ format: 'uuid', description: 'Only what happened in this Institution' })
  @IsOptional()
  @LowerCaseUuid()
  @IsUUID()
  institutionId?: string;

  @ApiPropertyOptional({ format: 'uuid', description: 'Only what this person did' })
  @IsOptional()
  @LowerCaseUuid()
  @IsUUID()
  actorId?: string;

  @ApiPropertyOptional({ example: 'owner.add', description: 'One action, as `area.verb`' })
  @IsOptional()
  @IsString()
  @Length(3, 60)
  @Matches(ACTION)
  action?: string;

  @ApiPropertyOptional({
    example: 'student',
    description: 'Only entries about this kind of record',
  })
  @IsOptional()
  @IsString()
  @Length(1, 60)
  entityType?: string;

  @ApiPropertyOptional({ format: 'uuid', description: 'Only entries about this record' })
  @IsOptional()
  @LowerCaseUuid()
  @IsUUID()
  entityId?: string;

  @ApiPropertyOptional({ example: '2026-12-01', description: 'The first day, in India time' })
  @IsOptional()
  @IsCalendarDate()
  from?: string;

  @ApiPropertyOptional({ example: '2026-12-08', description: 'The last day, in India time' })
  @IsOptional()
  @IsCalendarDate()
  to?: string;

  @ApiPropertyOptional({ description: 'The nextCursor of the previous page' })
  @IsOptional()
  @IsString()
  @Length(1, 500)
  cursor?: string;

  @ApiPropertyOptional({ minimum: 1, maximum: MAX_LIMIT, default: DEFAULT_LIMIT })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MAX_LIMIT)
  limit: number = DEFAULT_LIMIT;
}

/** PLT-37 query: the same filters, over every Society, and by the role of the person who acted (1 Super Admin). */
export class PlatformAuditLogFilterDto extends AuditLogFilterDto {
  @ApiPropertyOptional({ format: 'uuid', description: 'Only what happened in this Society' })
  @IsOptional()
  @LowerCaseUuid()
  @IsUUID()
  societyId?: string;

  @ApiPropertyOptional({
    enum: [1, 2, 3, 4, 5],
    description:
      'Only what people of this role did: 1 Super Admin, 2 Owner, 3 Admin, 4 Teacher or Staff, 5 Parent',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(5)
  actorRoleCode?: number;
}
