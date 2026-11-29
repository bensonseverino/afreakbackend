/**
 * The authoritative hero/collection/lookbook queries (CMS CONNECTION FIX §4.2).
 *
 * Shared by the public routes and `/api/admin/diagnostics` so diagnostics
 * compares the admin's view with the exact query the storefront reads.
 */
import type { Env } from "../env";
import { all } from "./db";
import type { HeroSlideRow, LookbookRow, CollectionRow } from "../serializers";

export const HERO_SQL = `
  SELECT h.id, h.eyebrow, h.title, h.subtitle, h.cta_label, h.cta_url, h.sort,
         h.overlay_pct, h.text_theme,
         m.key AS media_key, m.alt AS media_alt, m.width AS media_w, m.height AS media_h,
         mm.key AS mobile_media_key, mm.alt AS mobile_media_alt,
         mm.width AS mobile_media_w, mm.height AS mobile_media_h
    FROM hero_slides h
    LEFT JOIN media m ON m.id = h.media_id
    LEFT JOIN media mm ON mm.id = h.mobile_media_id
   WHERE h.active = 1 ORDER BY h.sort ASC, h.id ASC LIMIT 5`;

/**
 * First six active bento tiles. Images are joined from media and the category
 * slug is used for the default `/shop?category=` URL.
 */
export const COLLECTIONS_SQL = `
  SELECT hc.id, hc.label, hc.link_url, hc.button_label,
         c.slug AS category_slug,
         m.key AS media_key, m.alt AS media_alt, m.width AS media_w, m.height AS media_h
    FROM home_collections hc
    LEFT JOIN categories c ON c.id = hc.category_id
    LEFT JOIN media m ON m.id = hc.media_id
   WHERE hc.active = 1 ORDER BY hc.sort ASC, hc.id ASC LIMIT 6`;

export const LOOKBOOK_SQL = `
  SELECT l.id, l.caption, l.link_url, l.sort,
         m.key AS media_key, m.alt AS media_alt, m.width AS media_w, m.height AS media_h
    FROM lookbook_items l JOIN media m ON m.id = l.media_id
    WHERE l.active = 1 ORDER BY l.sort ASC, l.id ASC LIMIT 24`;

export function fetchHeroSlides(env: Env): Promise<HeroSlideRow[]> {
  return all<HeroSlideRow>(env.DB, HERO_SQL);
}

export function fetchCollections(env: Env): Promise<CollectionRow[]> {
  return all<CollectionRow>(env.DB, COLLECTIONS_SQL);
}

export function fetchLookbookItems(env: Env): Promise<LookbookRow[]> {
  return all<LookbookRow>(env.DB, LOOKBOOK_SQL);
}
