import {
  authorStamps,
  type AuthorRef,
  type AuthorStamps,
} from '../../common/http/author-stamps.js';
import type { AppPlatform } from '../../common/http/minimum-app-versions.js';
import type { AppVersionRow } from './app-version.repository.js';

/** PLT-57 and the answer of PLT-58 (API design 10.4l). */
export interface AppVersionResource extends AuthorStamps {
  platform: AppPlatform;
  minimumVersion: string | null;
  updateUrl: string | null;
  version: number;
}

export function appVersionResource(
  row: AppVersionRow,
  people: ReadonlyMap<string, AuthorRef>,
): AppVersionResource {
  return {
    platform: row.platform,
    minimumVersion: row.minimum_version,
    updateUrl: row.update_url,
    version: row.version,
    ...authorStamps(row, people),
  };
}
