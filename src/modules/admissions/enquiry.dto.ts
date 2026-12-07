import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsArray,
  IsEmail,
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { PageQueryDto } from '../../common/pagination/pagination.js';
import { IsCalendarDate } from '../../common/validation/calendar-date.js';
import { LowerCaseUuid } from '../../common/validation/lower-case-uuid.js';
import { NotBlank } from '../../common/validation/not-blank.js';
import { PHONE_NUMBER, PhoneDto } from '../../common/validation/phone.dto.js';
import { VersionDto } from '../../common/validation/version.dto.js';
import { WhenPresent } from '../../common/validation/when-present.js';
import {
  ENQUIRY_SOURCES,
  ENQUIRY_STATUSES,
  GENDERS,
  MAX_PERSON_NAME,
  MAX_REMARKS,
} from './enquiry.rules.js';

/** ADM-01 query: a page of enquiries; query values are strings, so the statuses are converted. */
export class ListEnquiriesQueryDto extends PageQueryDto {
  @ApiPropertyOptional({ format: 'uuid', description: 'One Institution the caller reaches' })
  @IsOptional()
  @LowerCaseUuid()
  @IsUUID()
  institutionId?: string;

  @ApiPropertyOptional({
    format: 'uuid',
    description: 'The academic year; the Institution’s current one when absent',
  })
  @IsOptional()
  @LowerCaseUuid()
  @IsUUID()
  academicYearId?: string;

  @ApiPropertyOptional({
    enum: ENQUIRY_STATUSES,
    isArray: true,
    description: 'Repeat for several; every status when absent. "Pending" is 1 to 4, "Joined" is 5',
  })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    (Array.isArray(value) ? value : [value]).map((item: unknown) =>
      item === '' ? item : Number(item),
    ),
  )
  @IsArray()
  @IsIn(ENQUIRY_STATUSES, { each: true })
  enquiryStatus?: number[];
}

/** The details a new or changed enquiry can carry besides its required ones (PRD 7.13). */
class EnquiryDetailsDto {
  @ApiPropertyOptional({ maxLength: 100, nullable: true })
  @IsOptional()
  @IsString()
  @Length(1, 100)
  @NotBlank()
  studentLastName?: string | null;

  @ApiPropertyOptional({ enum: GENDERS, nullable: true, description: '1 Male, 2 Female, 3 Other' })
  @IsOptional()
  @IsInt()
  @IsIn(GENDERS)
  gender?: number | null;

  @ApiPropertyOptional({ nullable: true, example: '2021-03-09' })
  @IsOptional()
  @IsCalendarDate()
  dateOfBirth?: string | null;

  @ApiPropertyOptional({ maxLength: MAX_PERSON_NAME, nullable: true })
  @IsOptional()
  @IsString()
  @Length(1, MAX_PERSON_NAME)
  @NotBlank()
  fatherName?: string | null;

  @ApiPropertyOptional({ maxLength: MAX_PERSON_NAME, nullable: true })
  @IsOptional()
  @IsString()
  @Length(1, MAX_PERSON_NAME)
  @NotBlank()
  motherName?: string | null;

  @ApiPropertyOptional({ nullable: true, description: '6 to 15 digits' })
  @IsOptional()
  @Matches(PHONE_NUMBER)
  fatherPhone?: string | null;

  @ApiPropertyOptional({ nullable: true, description: '6 to 15 digits' })
  @IsOptional()
  @Matches(PHONE_NUMBER)
  motherPhone?: string | null;

  @ApiPropertyOptional({ nullable: true, description: '6 to 15 digits' })
  @IsOptional()
  @Matches(PHONE_NUMBER)
  alternateContactNumber?: string | null;

  @ApiPropertyOptional({ maxLength: 100, nullable: true })
  @IsOptional()
  @IsString()
  @Length(1, 100)
  @NotBlank()
  fatherOccupation?: string | null;

  @ApiPropertyOptional({ maxLength: 100, nullable: true })
  @IsOptional()
  @IsString()
  @Length(1, 100)
  @NotBlank()
  motherOccupation?: string | null;

  @ApiPropertyOptional({ maxLength: 1000, nullable: true })
  @IsOptional()
  @IsString()
  @Length(1, 1000)
  @NotBlank()
  residentialAddress?: string | null;

  @ApiPropertyOptional({ maxLength: 200, nullable: true })
  @IsOptional()
  @IsString()
  @Length(1, 200)
  @NotBlank()
  previousSchoolName?: string | null;

  @ApiPropertyOptional({
    enum: ENQUIRY_SOURCES,
    nullable: true,
    description:
      '1 Walk-in, 2 Phone call, 3 Reference, 4 Newspaper, 5 Pamphlet, 6 Hoarding, 7 Website, 8 Social media, 9 Other',
  })
  @IsOptional()
  @IsInt()
  @IsIn(ENQUIRY_SOURCES)
  enquirySource?: number | null;

  @ApiPropertyOptional({ maxLength: 150, nullable: true })
  @IsOptional()
  @IsString()
  @Length(1, 150)
  @NotBlank()
  enquirySourceDetail?: string | null;

  @ApiPropertyOptional({
    nullable: true,
    example: '2026-12-20',
    description: 'Today or later while the enquiry is open',
  })
  @IsOptional()
  @IsCalendarDate()
  followUpDate?: string | null;

  @ApiPropertyOptional({ maxLength: MAX_REMARKS, nullable: true })
  @IsOptional()
  @IsString()
  @Length(1, MAX_REMARKS)
  @NotBlank()
  remarks?: string | null;

  @ApiPropertyOptional({
    format: 'uuid',
    nullable: true,
    description: 'An active staff member of the Society who reaches the Institution',
  })
  @IsOptional()
  @LowerCaseUuid()
  @IsUUID()
  assignedStaffMemberId?: string | null;
}

/** ADM-02 body: the quick add needs the first five fields, the full enquiry adds the rest. A new enquiry is New. */
export class CreateEnquiryDto extends EnquiryDetailsDto {
  @ApiProperty({ format: 'uuid' })
  @LowerCaseUuid()
  @IsUUID()
  institutionId!: string;

  @ApiPropertyOptional({
    format: 'uuid',
    description:
      'The academic year the child is wanted for; the Institution’s current year when absent',
  })
  @WhenPresent()
  @LowerCaseUuid()
  @IsUUID()
  academicYearId?: string;

  @ApiProperty({ minLength: 1, maxLength: 100 })
  @IsString()
  @Length(1, 100)
  @NotBlank()
  studentFirstName!: string;

  @ApiProperty({ format: 'uuid', description: 'A class of the Institution' })
  @LowerCaseUuid()
  @IsUUID()
  classId!: string;

  @ApiProperty({ type: PhoneDto })
  @IsObject()
  @ValidateNested()
  @Type(() => PhoneDto)
  studentPhone!: PhoneDto;

  @ApiProperty({ maxLength: 254 })
  @IsEmail()
  @MaxLength(254)
  email!: string;
}

/**
 * ADM-04 body: `version` and what changes; what is left out stays, and `null` clears an optional field. The status
 * and follow-up date follow the rules of ADM-05.
 */
export class UpdateEnquiryDto extends EnquiryDetailsDto {
  @ApiProperty({ minimum: 1, example: 3 })
  @IsInt()
  @Min(1)
  version!: number;

  @ApiPropertyOptional({ format: 'uuid' })
  @WhenPresent()
  @LowerCaseUuid()
  @IsUUID()
  academicYearId?: string;

  @ApiPropertyOptional({ minLength: 1, maxLength: 100 })
  @WhenPresent()
  @IsString()
  @Length(1, 100)
  @NotBlank()
  studentFirstName?: string;

  @ApiPropertyOptional({ format: 'uuid' })
  @WhenPresent()
  @LowerCaseUuid()
  @IsUUID()
  classId?: string;

  @ApiPropertyOptional({ type: PhoneDto })
  @WhenPresent()
  @IsObject()
  @ValidateNested()
  @Type(() => PhoneDto)
  studentPhone?: PhoneDto;

  @ApiPropertyOptional({ maxLength: 254 })
  @WhenPresent()
  @IsEmail()
  @MaxLength(254)
  email?: string;

  @ApiPropertyOptional({ enum: ENQUIRY_STATUSES })
  @WhenPresent()
  @IsInt()
  @IsIn(ENQUIRY_STATUSES)
  enquiryStatus?: number;
}

/** ADM-05 body: the status, and the follow-up date and remarks that go with it. */
export class FollowUpDto extends VersionDto {
  @ApiProperty({
    enum: ENQUIRY_STATUSES,
    description:
      '1 New, 2 Follow up, 3 Visited, 4 Interested, 5 Admitted, 6 Not interested, 7 Closed',
  })
  @IsInt()
  @IsIn(ENQUIRY_STATUSES)
  enquiryStatus!: number;

  @ApiPropertyOptional({
    nullable: true,
    description: 'Today or later while the status is 1 to 4; cleared by 6 and 7',
  })
  @IsOptional()
  @IsCalendarDate()
  followUpDate?: string | null;

  @ApiPropertyOptional({ maxLength: MAX_REMARKS, nullable: true })
  @IsOptional()
  @IsString()
  @Length(1, MAX_REMARKS)
  @NotBlank()
  remarks?: string | null;
}
