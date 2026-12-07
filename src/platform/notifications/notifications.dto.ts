import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsObject,
  IsString,
  IsUUID,
  Length,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { DEFAULT_LIMIT, MAX_LIMIT } from '../../common/pagination/pagination.js';
import { LowerCaseUuid } from '../../common/validation/lower-case-uuid.js';

/**
 * The categories a person may switch the push of off (DDD 9.8): 1 Attendance, 2 Diary, 3 Events and holidays,
 * 4 Exam datesheets and results, 5 Fees, 6 Admission follow-ups, 7 Marks sheets, 8 Announcements, 9 AI reports,
 * 10 Platform dues. Category 0 (login code, account, access change) is always sent and has no setting.
 */
export const PREFERENCE_CATEGORIES = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10] as const;

/** 1 Only for you, 2 All, 3 All teachers, 4 All students (DDD 9.8). */
export const INBOX_TABS = [1, 2, 3, 4] as const;
export type InboxTab = (typeof INBOX_TABS)[number];

/** The tab a request names, when it names one. A query value is a string, so it takes the number transform. */
export class TabQueryDto {
  @ApiProperty({
    required: false,
    enum: INBOX_TABS,
    description: '1 Only for you ... 4 All students',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @IsIn(INBOX_TABS)
  tab?: InboxTab;
}

/** NTF-01 query: a tab (the first, "Only for you", by default), optionally one child, a page at a time. */
export class ListNotificationsQueryDto extends TabQueryDto {
  @ApiProperty({ required: false, format: 'uuid', description: 'Only what is about this child' })
  @IsOptional()
  @LowerCaseUuid()
  @IsUUID()
  studentId?: string;

  @ApiProperty({ required: false, description: 'The nextCursor of the previous page' })
  @IsOptional()
  @IsString()
  @Length(1, 500)
  cursor?: string;

  @ApiProperty({ required: false, minimum: 1, maximum: MAX_LIMIT, default: DEFAULT_LIMIT })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MAX_LIMIT)
  limit: number = DEFAULT_LIMIT;
}

/** ME-04 body: this session's push token. */
export class PushDeviceDto {
  @ApiProperty({ minLength: 1, maxLength: 512 })
  @IsString()
  @Length(1, 512)
  fcmToken!: string;

  @ApiProperty({ enum: [1, 2], description: '1 Android, 2 iOS' })
  @IsInt()
  @IsIn([1, 2])
  platform!: 1 | 2;

  @ApiProperty({ required: false, maxLength: 20 })
  @IsOptional()
  @IsString()
  @MaxLength(20)
  appVersion?: string;

  @ApiProperty({
    required: false,
    minLength: 2,
    maxLength: 5,
    description: 'The language of push text',
    default: 'en',
  })
  @IsOptional()
  @IsString()
  @MinLength(2)
  @MaxLength(5)
  language?: string;
}

/** One category of ME-06: its push on or off. Category 0 and any code outside 1 to 10 are 400. */
export class NotificationPreferenceDto {
  @ApiProperty({ enum: PREFERENCE_CATEGORIES, description: '1 Attendance ... 10 Platform dues' })
  @IsInt()
  @IsIn(PREFERENCE_CATEGORIES)
  category!: number;

  @ApiProperty()
  @IsBoolean()
  pushEnabled!: boolean;
}

/** ME-06 body: the categories that change; the ones left out keep what they had. */
export class NotificationPreferencesDto {
  @ApiProperty({ type: [NotificationPreferenceDto], minItems: 1, maxItems: 10 })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(PREFERENCE_CATEGORIES.length)
  @IsObject({ each: true })
  @ValidateNested({ each: true })
  @Type(() => NotificationPreferenceDto)
  categories!: NotificationPreferenceDto[];
}
