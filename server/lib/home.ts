/** Shared homepage/shell assembly used by `/api/home` and `/api/shell`. */
import type { Env } from "../env";
import { all } from "./db";
import { currencyConfig, getSettings } from "./settings";
import { getContentVersion } from "./contentVersion";
import { imageShape, type ImageRef } from "./media";
import {
  serializeAnnouncement,
  serializeBrand,
  serializeFooterV2,
  serializeListingPages,
  serializeNav,
  serializeNewsletter,
  serializeProductPlaceholder,
  serializePromoBanner,
  serializeImage,
} from "../serializers";

const SHELL_SETTINGS_KEYS = [
  "store", "currency", "product_placeholder", "announcement", "nav", "home_sections", "promo_banner",
  "newsletter", "footer", "brand", "listing_pages",
];

type MediaRow = { id: string; key: string; alt: string | null; width: number | null; height: number | null };

/** Resolve CMS media ids to the public `{url, alt, width, height}` shape. */
export async function resolveMedia(env: Env, ids: Array<string | null | undefined>): Promise<Map<string, ImageRef>> {
  const unique = [...new Set(ids.filter((id): id is string => typeof id === "string" && !!id))].slice(0, 12);
  const map = new Map<string, ImageRef>();
  if (!unique.length) return map;
  const rows = await all<MediaRow>(
    env.DB,
    `SELECT id, key, alt, width, height FROM media WHERE id IN (${unique.map(() => "?").join(",")})`,
    unique,
  );
  for (const row of rows) {
    map.set(row.id, imageShape({
      key: row.key, alt: row.alt, width: row.width, height: row.height,
    }) as ImageRef);
  }
  return map;
}

/** Categories with published-product counts, normalised for the storefront. */
export async function shellCategories(env: Env) {
  const rows = await all<{
    slug: string; name: string; count: number;
    key: string | null; alt: string | null; width: number | null; height: number | null;
  }>(
    env.DB,
    `SELECT c.slug, c.name, COUNT(p.id) AS count,
            m.key, m.alt, m.width, m.height
       FROM categories c
       LEFT JOIN products p ON p.category_id = c.id AND p.status = 'published'
       LEFT JOIN media m ON m.id = c.image_media_id
      WHERE c.show_in_menu = 1
      GROUP BY c.id
      ORDER BY c.sort ASC, c.name ASC
      LIMIT 24`,
  );
  return rows.map((row) => ({
    slug: row.slug,
    name: row.name,
    count: Number(row.count ?? 0),
    image: serializeImage({
      key: row.key, alt: row.alt, width: row.width, height: row.height,
    }),
  }));
}

/** The shell object: everything Navbar/Footer/announcement need on any route. */
export async function buildShell(env: Env) {
  const [version, settings, categories] = await Promise.all([
    getContentVersion(env),
    getSettings(env, SHELL_SETTINGS_KEYS),
    shellCategories(env),
  ]);
  const currency = currencyConfig(env, settings);
  const brandRaw = (settings.brand ?? {}) as Record<string, unknown>;
  const promoRaw = (settings.promo_banner ?? {}) as Record<string, unknown>;
  const newsRaw = (settings.newsletter ?? {}) as Record<string, unknown>;
  const placeholderRaw = (settings.product_placeholder ?? {}) as Record<string, unknown>;
  const footerRaw = (settings.footer ?? {}) as Record<string, unknown>;
  const wordmarkRaw = (footerRaw.wordmark ?? {}) as Record<string, unknown>;
  const media = await resolveMedia(env, [
    wordmarkRaw.mediaId as string | null,
    placeholderRaw.mediaId as string | null,
    brandRaw.logoMediaId as string | null,
    brandRaw.logoLightMediaId as string | null,
    promoRaw.mediaId as string | null,
    newsRaw.mediaId as string | null,
  ]);

  return {
    version,
    productPlaceholder: serializeProductPlaceholder(
      settings.product_placeholder,
      media.get(String(placeholderRaw.mediaId ?? "")) ?? null,
    ),
    brand: serializeBrand(
      settings.brand,
      media.get(String(brandRaw.logoMediaId ?? "")) ?? null,
      media.get(String(brandRaw.logoLightMediaId ?? "")) ?? null,
    ),
    announcement: serializeAnnouncement(settings.announcement),
    nav: serializeNav(settings.nav),
    categories,
    footer: serializeFooterV2(
      settings.footer,
      media.get(String(wordmarkRaw.mediaId ?? "")) ?? null,
    ),
    currency: { code: currency.code, locale: currency.locale },
    listingPages: serializeListingPages(settings.listing_pages),
    // Sections below are part of the shell payload so `/api/home` can reuse it.
    _settings: settings,
    _media: media,
  };
}
