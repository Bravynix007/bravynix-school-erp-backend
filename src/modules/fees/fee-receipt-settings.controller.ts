import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Put,
  StreamableFile,
} from '@nestjs/common';
import { ApiProduces, ApiTags } from '@nestjs/swagger';
import type { Principal } from '../../common/auth/access-token-verifier.js';
import { CurrentPrincipal } from '../../common/auth/current-principal.decorator.js';
import { Policy } from '../../common/auth/policy.decorator.js';
import { RoleCode } from '../../common/auth/roles.js';
import { RawResponse } from '../../common/http/raw-response.decorator.js';
import { UuidParamPipe } from '../../common/http/uuid-param.pipe.js';
import { FeeReceiptChoicesDto, UpdateFeeReceiptSettingsDto } from './fee-receipt-settings.dto.js';
import type { FeeReceiptSettingsResource } from './fee-receipt-settings.resource.js';
import { FeeReceiptSettingsService } from './fee-receipt-settings.service.js';

const WRITERS = [RoleCode.SocietyOwner, RoleCode.InstitutionAdmin];

/** FEE-16 to FEE-18 (PRD 8.4, API design 10.21a): what a school's fee receipts show under its name. */
@ApiTags('Fees')
@Controller('institutions/:institutionId/fee-receipt')
export class FeeReceiptSettingsController {
  constructor(private readonly settings: FeeReceiptSettingsService) {}

  @Policy({
    roles: WRITERS,
    scope: 'institution',
    operationId: 'FEE-16',
    rule: 'What the Institution’s fee receipts show under its name (nothing until it saves a choice), and the logo, address and phone number its profile holds; 404 for an Institution the caller does not reach',
  })
  @Get()
  find(
    @CurrentPrincipal() principal: Principal,
    @Param('institutionId', UuidParamPipe) institutionId: string,
  ): Promise<FeeReceiptSettingsResource> {
    return this.settings.find(principal, institutionId);
  }

  @Policy({
    roles: WRITERS,
    scope: 'institution',
    operationId: 'FEE-17',
    rule: 'Saves whether fee receipts show the school’s logo, address and phone number, and the address and number to print instead of the profile’s; receipts made before keep theirs; 409 VERSION_CONFLICT; audited',
  })
  @Put()
  save(
    @CurrentPrincipal() principal: Principal,
    @Param('institutionId', UuidParamPipe) institutionId: string,
    @Body() body: UpdateFeeReceiptSettingsDto,
  ): Promise<FeeReceiptSettingsResource> {
    return this.settings.save(principal, institutionId, body);
  }

  @Policy({
    roles: WRITERS,
    scope: 'institution',
    operationId: 'FEE-18',
    rule: 'The receipt of a sample payment with the choice sent, saved or not, as an application/pdf file and not in the envelope; writes nothing',
  })
  @RawResponse()
  @Header('Cache-Control', 'no-store')
  @ApiProduces('application/pdf')
  @HttpCode(HttpStatus.OK)
  @Post('preview')
  async preview(
    @CurrentPrincipal() principal: Principal,
    @Param('institutionId', UuidParamPipe) institutionId: string,
    @Body() body: FeeReceiptChoicesDto,
  ): Promise<StreamableFile> {
    return new StreamableFile(await this.settings.preview(principal, institutionId, body), {
      type: 'application/pdf',
      disposition: 'inline; filename="fee-receipt-preview.pdf"',
    });
  }
}
