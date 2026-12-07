import type { RoleCode } from '../../common/auth/roles.js';
import {
  authorStamps,
  type AuthorRef,
  type AuthorStamps,
} from '../../common/http/author-stamps.js';
import type { AdBannerRow } from './ad-banner.repository.js';
import { isLive, mayEdit } from './ad-banner.rules.js';

/** One banner as an admin reads it (API design 9.10, PRD 7.14). */
export interface AdBannerResource extends AuthorStamps {
  id: string;
  title: string;
  /** The banner's picture: its ID and its public address; null for one that is gone. */
  image: { id: string; url: string } | null;
  sourceImageUrl: string | null;
  linkUrl: string | null;
  startDate: string;
  endDate: string;
  audience: number;
  displayOrder: number;
  scope: number;
  institutionId: string | null;
  /** Derived: today is one of its days, so the carousel shows it. */
  isLive: boolean;
  /** Whether the caller sees Edit and Delete on it (PRD 7.14). */
  canEdit: boolean;
  status: number;
  version: number;
}

export function adBannerResource(
  row: AdBannerRow,
  role: RoleCode | null,
  today: string,
  people: ReadonlyMap<string, AuthorRef>,
  imageUrls: ReadonlyMap<string, string>,
): AdBannerResource {
  const url = imageUrls.get(row.image_file_id);
  return {
    id: row.id,
    title: row.title,
    image: url ? { id: row.image_file_id, url } : null,
    sourceImageUrl: row.source_image_url,
    linkUrl: row.link_url,
    startDate: row.start_date,
    endDate: row.end_date,
    audience: row.audience,
    displayOrder: row.display_order,
    scope: row.scope,
    institutionId: row.institution_id,
    isLive: isLive(row, today),
    canEdit: mayEdit(role, row.scope),
    status: row.status,
    version: row.version,
    ...authorStamps(row, people),
  };
}

/** A banner of the home carousel: what the app draws, and where a tap goes (API design 10.27). */
export interface CarouselBanner {
  id: string;
  title: string;
  image: { id: string; url: string };
  linkUrl: string | null;
}
