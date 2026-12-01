import { Body, Controller, Get, Param, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Principal } from '../../common/auth/access-token-verifier.js';
import { CurrentPrincipal } from '../../common/auth/current-principal.decorator.js';
import { Policy } from '../../common/auth/policy.decorator.js';
import { RoleCode } from '../../common/auth/roles.js';
import { ApiResult } from '../../common/http/api-result.js';
import { ResultCode } from '../../common/http/error-codes.js';
import { UuidParamPipe } from '../../common/http/uuid-param.pipe.js';
import { CreateFeeStructureDto, GetFeeStructureQueryDto } from './fee-structure.dto.js';
import type { FeeStructureResource } from './fee-structure.resource.js';
import { FeeStructureService } from './fee-structure.service.js';

const WRITERS = [RoleCode.SocietyOwner, RoleCode.InstitutionAdmin];

/** FEE-01 to FEE-03 (API design 9.9, 10.17): the fee structures of an Institution (PRD 8.1, 8.2). */
@ApiTags('Fees')
@Controller('fee-structures')
export class FeeStructureController {
  constructor(private readonly structures: FeeStructureService) {}

  @Policy({
    roles: WRITERS,
    scope: 'institution',
    operationId: 'FEE-01',
    rule: 'The fees structure that applies to a class, or to one of its sections (its own, else the class’s), in a year; 200 with no data and code NO_FEE_STRUCTURE when there is none',
  })
  @Get()
  applying(
    @CurrentPrincipal() principal: Principal,
    @Query() query: GetFeeStructureQueryDto,
  ): Promise<ApiResult<FeeStructureResource | null>> {
    return this.structures.applying(principal, query);
  }

  @Policy({
    roles: WRITERS,
    scope: 'institution',
    operationId: 'FEE-02',
    rule: 'Adds the fees structure of a class or of one section for a year, with its categories and instalment dates, and opens an account for every student it bills (409 FEE_STRUCTURE_EXISTS, 409 DUPLICATE_CATEGORY, 422 SECTION_NOT_IN_CLASS, INSTALMENT_DATE_OUTSIDE_YEAR, INSTALMENT_DATES_NOT_ASCENDING, WOULD_OVERPAY)',
  })
  @Post()
  async create(
    @CurrentPrincipal() principal: Principal,
    @Body() body: CreateFeeStructureDto,
  ): Promise<ApiResult<FeeStructureResource>> {
    return ApiResult.created(
      await this.structures.create(principal, body),
      ResultCode.FEE_STRUCTURE_ADDED,
    );
  }

  @Policy({
    roles: WRITERS,
    scope: 'institution',
    operationId: 'FEE-03',
    rule: 'One fees structure with its categories and instalment dates; 404 when deactivated',
  })
  @Get(':structureId')
  get(
    @CurrentPrincipal() principal: Principal,
    @Param('structureId', UuidParamPipe) structureId: string,
  ): Promise<FeeStructureResource> {
    return this.structures.get(principal, structureId);
  }
}
