import { Hono } from "hono";
import type { AppEnv } from "../../env";
import { batch } from "../../lib/db";
import { ok } from "../../lib/http";
import { rowsToCards, type CardRow } from "../../lib/catalog";
import { COLLECTIONS_SQL, HERO_SQL } from "../../lib/contentQueries";
import { buildShell } from "../../lib/home";
import { setContentCache } from "../../middleware/cache";
import {
  serializeCollectionTile,
  serializeHeroSlide,
  serializeHomeSections,
  serializeNewsletter,
  serializeProductCard,
  serializePromoBanner,
  serializeImage,
  type CollectionRow,
  type HeroSlideRow,
} from "../../serializers";

const app = new Hono<AppEnv>();

/**
 * GET /home (v2) — the whole homepage + shell in one cached request.
 * Removed legacy keys: featured, showcase, lookbook, shippingBanner,
 * promoBar, menuFeature. Legacy DB rows stay for rollback (spec §2).
 */
app.get("/", async (c) => {
  const shell = await buildShell(c.env);
  if (setContentCache(c, shell.version)) return c.body(null, 304);

  const settings = shell._settings;
  const media = shell._media;
  const sections = serializeHomeSections(settings.home_sections);
  const limit = sections.newArrivals.limit;

  const [heroResult, collectionsResult, arrivalsResult, fillerResult] = await batch(c.env.DB, [
    { sql: HERO_SQL },
    { sql: COLLECTIONS_SQL },
    {
      sql: `${listCardRowsSql()}
             WHERE p.status = 'published' AND p.is_new = 1
             ORDER BY (p.new_sort IS NULL), p.new_sort, p.created_at DESC, p.id DESC
             LIMIT ?`,
      params: [limit],
    },
    {
      sql: `${listCardRowsSql()}
             WHERE p.status = 'published'
             ORDER BY p.created_at DESC, p.id DESC LIMIT ?`,
      params: [12],
    },
  ]);

  const heroRows = (heroResult.results ?? []) as unknown as HeroSlideRow[];
  const collectionRows = (collectionsResult.results ?? []) as unknown as CollectionRow[];
  let arrivalRows = (arrivalsResult.results ?? []) as unknown as CardRow[];
  const fillerRows = (fillerResult.results ?? []) as unknown as CardRow[];

  // Never show a sparse grid: top up with the newest published products.
  if (arrivalRows.length < limit) {
    const seen = new Set(arrivalRows.map((row) => row.id));
    for (const row of fillerRows) {
      if (arrivalRows.length >= limit) break;
      if (!seen.has(row.id)) {
        arrivalRows = [...arrivalRows, row];
        seen.add(row.id);
      }
    }
  }

  const [arrivals, heroSlides] = await Promise.all([
    rowsToCards(c.env, arrivalRows.slice(0, limit)),
    Promise.resolve(heroRows.map(serializeHeroSlide)),
  ]);

  const promoRaw = (settings.promo_banner ?? {}) as Record<string, unknown>;
  const newsRaw = (settings.newsletter ?? {}) as Record<string, unknown>;

  const promoImage = resolveLegacyImage(promoRaw.image, media.get(String(promoRaw.mediaId ?? "")) ?? null);
  const newsletterImage = resolveLegacyImage(newsRaw.image, media.get(String(newsRaw.mediaId ?? "")) ?? null);

  return ok(c, {
    version: shell.version,
    productPlaceholder: shell.productPlaceholder,
    brand: shell.brand,
    announcement: shell.announcement,
    nav: shell.nav,
    categories: shell.categories,
    hero: heroSlides,
    newArrivals: {
      ...sections.newArrivals,
      items: arrivals.map((card) => serializeProductCard(card as unknown as Record<string, unknown>)),
    },
    promoBanner: serializePromoBanner(settings.promo_banner, promoImage),
    collections: {
      ...sections.collections,
      tiles: collectionRows.map(serializeCollectionTile),
    },
    newsletter: serializeNewsletter(settings.newsletter, newsletterImage),
    footer: shell.footer,
    currency: shell.currency,
    listingPages: shell.listingPages,
    // The same shell object the lightweight endpoint returns.
    shell: {
      version: shell.version,
      productPlaceholder: shell.productPlaceholder,
      brand: shell.brand,
      announcement: shell.announcement,
      nav: shell.nav,
      categories: shell.categories,
      footer: shell.footer,
      currency: shell.currency,
      listingPages: shell.listingPages,
    },
  });
});

/** CARD_SELECT without the trailing semicolon, for use in batch statements. */
function listCardRowsSql(): string {
  // `listCardRows` builds its SQL from the same select; reuse it by asking for
  // one row with no WHERE and stripping the generated clause is fragile, so
  // keep the select text in one exported helper below.
  return CARD_SELECT_SQL;
}

const CARD_SELECT_SQL = `SELECT p.id, p.slug, p.name, p.price_cents, p.old_price_cents,
       p.size_type,
       COALESCE(p.price_from_cents, p.price_cents) AS price_from_cents,
       COALESCE(p.price_to_cents, p.price_cents) AS price_to_cents,
       p.is_new, p.is_featured, p.badge_text, p.new_sort, p.has_discount,
       p.status, p.rating_avg, p.review_count, p.category_id,
       c.slug AS category_slug, c.name AS category_name
  FROM products p
  LEFT JOIN categories c ON c.id = p.category_id`;

/** Older CMS rows may hold a media reference object instead of a media id. */
function resolveLegacyImage(value: unknown, fallback: ReturnType<typeof serializeImage>) {
  if (!value || typeof value !== "object") return fallback;
  const image = value as Record<string, unknown>;
  if (typeof image.key === "string" && image.key) {
    return serializeImage({
      key: image.key,
      alt: typeof image.alt === "string" ? image.alt : null,
      width: typeof image.width === "number" ? image.width : null,
      height: typeof image.height === "number" ? image.height : null,
    });
  }
  if (typeof image.url === "string" && image.url) {
    return {
      url: image.url,
      alt: typeof image.alt === "string" ? image.alt : null,
      width: typeof image.width === "number" ? image.width : null,
      height: typeof image.height === "number" ? image.height : null,
    };
  }
  return fallback;
}

export default app;
