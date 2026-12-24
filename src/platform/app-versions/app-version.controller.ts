import { Body, Controller, Get, Param, Put } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Principal } from '../../common/auth/access-token-verifier.js';
import { CurrentPrincipal } from '../../common/auth/current-principal.decorator.js';
import { superAdminPolicy } from '../../common/auth/platform-policy.js';
import { AppException } from '../../common/http/app-exception.js';
import type { AppPlatform } from '../../common/http/minimum-app-versions.js';
import { UpdateAppVersionDto } from './app-version.dto.js';
import type { AppVersionResource } from './app-version.resource.js';
import { AppVersionService } from './app-version.service.js';

const PLATFORMS = new Map<string, AppPlatform>([
  ['1', 1],
  ['2', 2],
]);

/** PLT-57 and PLT-58 (API design 10.4l): Super Admin makes old versions of the mobile app update. */
@ApiTags('Platform: app versions')
@Controller('platform/app-versions')
export class AppVersionController {
  constructor(private readonly versions: AppVersionService) {}

  @superAdminPolicy(
    'PLT-57',
    'Lists the oldest version of the Android and iOS apps that may still call the API, with the download link',
  )
  @Get()
  list(@CurrentPrincipal() principal: Principal): Promise<AppVersionResource[]> {
    return this.versions.list(principal);
  }

  @superAdminPolicy(
    'PLT-58',
    'Sets or lifts the forced update of one platform (1 Android, 2 iOS): older apps get 426 APP_UPDATE_REQUIRED with the link; 404 unknown platform, 409 VERSION_CONFLICT; audited',
  )
  @Put(':platform')
  update(
    @CurrentPrincipal() principal: Principal,
    @Param('platform') platform: string,
    @Body() body: UpdateAppVersionDto,
  ): Promise<AppVersionResource> {
    const known = PLATFORMS.get(platform);
    if (!known) throw AppException.notFound();
    return this.versions.update(principal, known, body);
  }
}
