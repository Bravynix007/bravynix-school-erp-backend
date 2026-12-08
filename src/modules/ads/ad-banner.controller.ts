import { Body, Controller, Delete, Get, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Principal } from '../../common/auth/access-token-verifier.js';
import { CurrentPrincipal } from '../../common/auth/current-principal.decorator.js';
import { Policy } from '../../common/auth/policy.decorator.js';
import { RoleCode } from '../../common/auth/roles.js';
import { ApiResult } from '../../common/http/api-result.js';
import { UuidParamPipe } from '../../common/http/uuid-param.pipe.js';
import { CreateAdBannerDto, ListAdBannersQueryDto, UpdateAdBannerDto } from './ad-banner.dto.js';
import type { AdBannerResource } from './ad-banner.resource.js';
import { AdBannerService } from './ad-banner.service.js';

/** Banners belong to a school's own marketing: its Owner and Admins manage them, nobody else, the Super Admin included. */
const MANAGERS = [RoleCode.SocietyOwner, RoleCode.InstitutionAdmin];

/** ADS-01 to ADS-04 (API design 9.10): the advertisement banners of a Society and its Institutions. */
@ApiTags('Ads')
@Controller('ad-banners')
export class AdBannerController {
  constructor(private readonly banners: AdBannerService) {}

  @Policy({
    roles: MANAGERS,
    scope: 'society',
    operationId: 'ADS-01',
    rule: 'The active banners of the Society and of the Institutions the caller reaches, in the order they are shown, whether or not they are live today; naming an Institution narrows it to that Institution’s and the Society’s',
  })
  @Get()
  list(
    @CurrentPrincipal() principal: Principal,
    @Query() query: ListAdBannersQueryDto,
  ): Promise<ApiResult<AdBannerResource[]>> {
    return this.banners.list(principal, query);
  }

  @Policy({
    roles: MANAGERS,
    scope: 'institution',
    operationId: 'ADS-02',
    rule: 'The Owner adds a banner of either scope; an Admin only of an Institution they administer (403 SCOPE_NOT_ALLOWED for the Society’s); the picture is a Ready banner picture the caller uploaded or imported (FIL-01, FIL-04)',
  })
  @Post()
  async create(
    @CurrentPrincipal() principal: Principal,
    @Body() body: CreateAdBannerDto,
  ): Promise<ApiResult<AdBannerResource>> {
    return ApiResult.created(await this.banners.create(principal, body));
  }

  @Policy({
    roles: MANAGERS,
    scope: 'society',
    operationId: 'ADS-03',
    rule: 'The Owner changes any banner of the Society; an Admin only an Institution banner of an Institution they administer (403 SCOPE_NOT_ALLOWED for the Society’s); versioned',
  })
  @Patch(':bannerId')
  update(
    @CurrentPrincipal() principal: Principal,
    @Param('bannerId', UuidParamPipe) bannerId: string,
    @Body() body: UpdateAdBannerDto,
  ): Promise<AdBannerResource> {
    return this.banners.update(principal, bannerId, body);
  }

  @Policy({
    roles: MANAGERS,
    scope: 'society',
    operationId: 'ADS-04',
    rule: 'Removes a banner as ADS-03 changes it: the Owner any, an Admin only an Institution’s; the banner is deactivated and nothing is deleted',
  })
  @Delete(':bannerId')
  deactivate(
    @CurrentPrincipal() principal: Principal,
    @Param('bannerId', UuidParamPipe) bannerId: string,
  ): Promise<{ id: string; status: 0 }> {
    return this.banners.deactivate(principal, bannerId);
  }
}
