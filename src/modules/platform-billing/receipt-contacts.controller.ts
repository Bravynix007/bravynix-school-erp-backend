import { Body, Controller, Get, Put } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Principal } from '../../common/auth/access-token-verifier.js';
import { CurrentPrincipal } from '../../common/auth/current-principal.decorator.js';
import { superAdminPolicy } from '../../common/auth/platform-policy.js';
import { UpdateReceiptContactsDto } from './receipt-contacts.dto.js';
import type { ReceiptContactsResource } from './receipt-contacts.resource.js';
import { ReceiptContactsService } from './receipt-contacts.service.js';

/** PLT-74 and PLT-75 (PRD 9.3): the contact details BravyNix prints on the receipt of a platform due. */
@ApiTags('Platform: billing')
@Controller('platform/receipt-contacts')
export class ReceiptContactsController {
  constructor(private readonly contacts: ReceiptContactsService) {}

  @superAdminPolicy('PLT-74', 'Gives the email, phone and address a receipt issued now would print')
  @Get()
  find(@CurrentPrincipal() principal: Principal): Promise<ReceiptContactsResource> {
    return this.contacts.find(principal);
  }

  @superAdminPolicy(
    'PLT-75',
    'Sets the contact details printed on receipts issued from now on; 409 VERSION_CONFLICT; audited',
  )
  @Put()
  update(
    @CurrentPrincipal() principal: Principal,
    @Body() body: UpdateReceiptContactsDto,
  ): Promise<ReceiptContactsResource> {
    return this.contacts.update(principal, body);
  }
}
