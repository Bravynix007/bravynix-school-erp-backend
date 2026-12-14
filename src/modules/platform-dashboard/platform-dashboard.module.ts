import { Module } from '@nestjs/common';
import { AiModule } from '../ai/index.js';
import { DashboardService } from './dashboard.service.js';
import { PlatformDashboardController } from './platform-dashboard.controller.js';

/** The Super Admin dashboard (PRD 9.6): reads what Tenancy, Platform billing and the AI reports count and owns no data. */
@Module({
  imports: [AiModule],
  controllers: [PlatformDashboardController],
  providers: [DashboardService],
})
export class PlatformDashboardModule {}
