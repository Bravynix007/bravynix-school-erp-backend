import { Global, Module } from '@nestjs/common';
import { MinimumAppVersions } from '../../common/http/minimum-app-versions.js';
import { IdentityModule } from '../identity/index.js';
import { AppVersionController } from './app-version.controller.js';
import { AppVersionRepository } from './app-version.repository.js';
import { AppVersionService } from './app-version.service.js';

/** The forced app update (API design 5.2): global, because the version gate of every request asks it. */
@Global()
@Module({
  imports: [IdentityModule],
  controllers: [AppVersionController],
  providers: [
    AppVersionRepository,
    AppVersionService,
    { provide: MinimumAppVersions, useExisting: AppVersionService },
  ],
  exports: [MinimumAppVersions],
})
export class AppVersionsModule {}
