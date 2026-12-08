import { Module } from '@nestjs/common';
import { FilesModule } from '../../platform/files/index.js';
import { AdBannerController } from './ad-banner.controller.js';
import { AdBannerRepository } from './ad-banner.repository.js';
import { AdBannerService } from './ad-banner.service.js';

/** Ads (PRD 7.14): the banners of the home carousel, a school's own marketing to its teachers, students and parents. */
@Module({
  imports: [FilesModule],
  controllers: [AdBannerController],
  providers: [AdBannerRepository, AdBannerService],
  exports: [AdBannerService],
})
export class AdsModule {}
