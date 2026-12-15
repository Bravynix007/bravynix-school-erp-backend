import { Injectable } from '@nestjs/common';
import { Clock } from '../../common/time/clock.js';
import type { Tx } from '../database/index.js';
import { LogoFiles, type LogoOwner } from '../tenancy/index.js';
import { FileDirectory } from './file-directory.js';
import { FilePurpose } from './file-purposes.js';
import { FilesRepository } from './files.repository.js';
import { ObjectStorage } from './object-storage.js';

/** What Tenancy asks of the logo files (`LogoFiles`): purpose 1 for a Society, 2 for an Institution (DDD 16.2). */
@Injectable()
export class LogoFileDirectory extends LogoFiles {
  constructor(
    private readonly directory: FileDirectory,
    private readonly files: FilesRepository,
    private readonly storage: ObjectStorage,
    private readonly clock: Clock,
  ) {
    super();
  }

  requireLogo(tx: Tx, fileId: string, owner: LogoOwner, field: string): Promise<void> {
    return this.directory.requireReady(
      tx,
      fileId,
      {
        purpose:
          owner.institutionId === null ? FilePurpose.SocietyLogo : FilePurpose.InstitutionLogo,
        institutionId: owner.institutionId,
        societyId: owner.societyId,
      },
      field,
    );
  }

  async logoUrls(tx: Tx, ownerIds: readonly string[]): Promise<ReadonlyMap<string, string>> {
    const keys = await this.files.logoKeys(tx, ownerIds, this.clock.now());
    return new Map([...keys].map(([ownerId, key]) => [ownerId, this.storage.publicUrl(key)]));
  }
}
