import { Body, Controller, Delete, Get, Param, Put } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Principal } from '../../common/auth/access-token-verifier.js';
import { CurrentPrincipal } from '../../common/auth/current-principal.decorator.js';
import { superAdminPolicy } from '../../common/auth/platform-policy.js';
import { UuidParamPipe } from '../../common/http/uuid-param.pipe.js';
import type { FileLinks } from '../../platform/files/index.js';
import { DueProofService } from './due-proof.service.js';
import { AttachDueProofDto } from './due.dto.js';
import type { DueResource } from './due.resource.js';

/** PLT-65 to PLT-67: the proof that a due was paid, which only Super Admin sees (PRD 9.3). */
@ApiTags('Platform: Dues')
@Controller('platform/dues/:dueId/payment-proof')
export class PlatformDueProofController {
  constructor(private readonly proofs: DueProofService) {}

  @superAdminPolicy(
    'PLT-65',
    'Attaches the proof of a Paid due, a Ready file of purpose 15 uploaded for its Institution, in place of any it has; 409 INVALID_STATE for a due that is not Paid or a Society being deleted',
  )
  @Put()
  attach(
    @CurrentPrincipal() principal: Principal,
    @Param('dueId', UuidParamPipe) dueId: string,
    @Body() body: AttachDueProofDto,
  ): Promise<DueResource> {
    return this.proofs.attach(principal, dueId, body.fileId);
  }

  @superAdminPolicy('PLT-66', 'Removes the proof of a due and its file; 404 when it has none')
  @Delete()
  remove(
    @CurrentPrincipal() principal: Principal,
    @Param('dueId', UuidParamPipe) dueId: string,
  ): Promise<DueResource> {
    return this.proofs.remove(principal, dueId);
  }

  @superAdminPolicy(
    'PLT-67',
    'Gives five-minute links to look at the proof of a due and to save it, audited; 404 when it has none',
  )
  @Get()
  links(
    @CurrentPrincipal() principal: Principal,
    @Param('dueId', UuidParamPipe) dueId: string,
  ): Promise<FileLinks> {
    return this.proofs.links(principal, dueId);
  }
}
