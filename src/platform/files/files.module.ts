import {
  Global,
  Module,
  RequestMethod,
  type MiddlewareConsumer,
  type NestModule,
} from '@nestjs/common';
import { Clock } from '../../common/time/clock.js';
import { AppConfig } from '../../config/app-config.js';
import { LogoFiles } from '../tenancy/index.js';
import { FileDirectory } from './file-directory.js';
import { FilesController } from './files.controller.js';
import { FilesRepository } from './files.repository.js';
import { FilesService } from './files.service.js';
import { FenceImageFetcher, ImageFetcher } from './image-fetcher.js';
import { ImportLimiter } from './import-limiter.js';
import { LogoFileDirectory } from './logo-file-directory.js';
import { LocalObjectStorage, LOCAL_STORAGE_PATH } from './local-object-storage.js';
import { localStorageMiddleware } from './local-storage.middleware.js';
import { createObjectStorage } from './object-storage.factory.js';
import { ObjectStorage } from './object-storage.js';

/**
 * Files (SDD 10.7, API design 15). Storage is the local disk in development, tests and the demo, and R2 when
 * `STORAGE_DRIVER=r2`. The addresses the local disk hands out are served by `localStorageMiddleware`, which stands
 * in for R2 and is mounted only for it. Global, because Tenancy reads and checks the logos through `LogoFiles`, which
 * this module provides and Tenancy cannot import (Files depends on Tenancy).
 */
@Global()
@Module({
  providers: [
    FilesRepository,
    FilesService,
    FileDirectory,
    { provide: LogoFiles, useClass: LogoFileDirectory },
    ImportLimiter,
    { provide: ImageFetcher, useFactory: () => new FenceImageFetcher() },
    {
      provide: ObjectStorage,
      inject: [AppConfig, Clock],
      useFactory: ({ env }: AppConfig, clock: Clock) => createObjectStorage(env, clock),
    },
  ],
  controllers: [FilesController],
  exports: [FilesService, FileDirectory, ObjectStorage, LogoFiles],
})
export class FilesModule implements NestModule {
  constructor(private readonly storage: ObjectStorage) {}

  configure(consumer: MiddlewareConsumer): void {
    if (!(this.storage instanceof LocalObjectStorage)) return;
    consumer
      .apply(localStorageMiddleware(this.storage))
      .forRoutes({ path: `${LOCAL_STORAGE_PATH.slice(1)}/*address`, method: RequestMethod.ALL });
  }
}
