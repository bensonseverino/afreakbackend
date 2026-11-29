/**
 * Serializer layer (CMS CONNECTION FIX §4.3).
 *
 * Every public route maps D1 rows through these functions — no ad-hoc mapping
 * in route handlers, no snake_case leaking to the storefront (cause C-4).
 * The public contract is camelCase; arrays are always arrays; unknown optional
 * values are `null`; image objects are always `{ url, alt, width, height }`.
 */
import { imageShape } from "./lib/media";
import type { SettingsValues } from "./lib/settings";
import { mergeFooterDefaults, DEFAULT_FOOTER } from "../shared/footerDefaults.js";

export type ImageRef = { url: string; alt: string | null; width: number | null; height: number | null };

/* ------------------------------------------------------------------ *
 * Settings values
 * ------------------------------------------------------------------ */

/**
 * Settings are stored as JSON text. Parse once — and guard against values that
 * were written double-encoded (`"\"{...}\""`) by an older client.
 */
export function parseSettingValue<T = unknown>(value: T): unknown {
  let current: unknown = value;
  for (let i = 0; i < 2; i += 1) {
    if (typeof current !== "string") break;
    try {
      current = JSON.parse(current);
    } catch {
      break;
    }
  }
  return current;
}

function obj(value: unknown): Record<string, unknown> {
  const parsed = parseSettingValue(value);
  return parsed && typeof parsed === "object" && !Array.isArray(parsed)
    ? (parsed as Record<string, unknown>)
    : {};
}

function text(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

function nullableText(value: unknown): string | null {
  return typeof value === "string" && value.length ? value : null;
}

function bool(value: unknown, fallback = false): boolean {
  return typeof value === "boolean" ? value : fallback;
}

function int(value: unknown, fallback = 0): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

/* ------------------------------------------------------------------ *
 * Images & content rows
 * ------------------------------------------------------------------ */

export function serializeImage(
  row: { key?: string | null; alt?: string | null; width?: number | null; height?: number | null } | null,
): ImageRef | null {
  if (!row?.key) return null;
  return imageShape({
    key: row.key,
    alt: row.alt ?? null,
    width: row.width ?? null,
    height: row.height ?? null,
  }) as ImageRef;
}

export type HeroSlideRow = {
  id: number;
  eyebrow: string | null;
  title: string;
  subtitle: string | null;
  cta_label: string | null;
  cta_url: string | null;
  sort?: number;
  media_key?: string | null;
  media_alt?: string | null;
  media_w?: number | null;
  media_h?: number | null;
  overlay_pct?: number | null;
  text_theme?: string | null;
  mobile_media_key?: string | null;
  mobile_media_alt?: string | null;
  mobile_media_w?: number | null;
  mobile_media_h?: number | null;
};

export function serializeHeroSlide(row: HeroSlideRow) {
  return {
    id: row.id,
    eyebrow: nullableText(row.eyebrow),
    title: text(row.title),
    subtitle: nullableText(row.subtitle),
    ctaLabel: nullableText(row.cta_label),
    ctaUrl: nullableText(row.cta_url),
    image: serializeImage({
      key: row.media_key,
      alt: row.media_alt,
      width: row.media_w,
      height: row.media_h,
    }),
    overlayPct: Math.min(80, Math.max(0, int(row.overlay_pct, 40))),
    textTheme: row.text_theme === 'dark' ? 'dark' : 'light',
    mobileImage: serializeImage({
      key: row.mobile_media_key,
      alt: row.mobile_media_alt,
      width: row.mobile_media_w,
      height: row.mobile_media_h,
    }),
  };
}

export type LookbookRow = {
  id: number;
  caption: string | null;
  link_url: string | null;
  sort?: number;
  media_key: string | null;
  media_alt: string | null;
  media_w: number | null;
  media_h: number | null;
};

export function serializeLookbookItem(row: LookbookRow) {
  return {
    id: row.id,
    caption: nullableText(row.caption),
    linkUrl: nullableText(row.link_url),
    image: serializeImage({
      key: row.media_key,
      alt: row.media_alt,
      width: row.media_w,
      height: row.media_h,
    }),
  };
}

/**
 * Catalogue cards already arrive shape-normalised from `lib/catalog`; this
 * keeps the two layers honest (a card is the same object wherever it appears).
 */
export function serializeProductCard(card: Record<string, unknown> | null) {
  if (!card) return null;
  return { ...card, id: int(card.id), soldOut: bool(card.soldOut) };
}

/* ------------------------------------------------------------------ *
 * Settings → public contract
 * ------------------------------------------------------------------ */

export function serializeStore(value: unknown) {
  const v = obj(value);
  const social = obj(v.social);
  return {
    name: text(v.name, "AFREAK"),
    email: text(v.email, ""),
    currency: text(v.currency, "KES"),
    social: {
      instagram: text(social.instagram),
      tiktok: text(social.tiktok),
      x: text(social.x),
      youtube: text(social.youtube),
      pinterest: text(social.pinterest),
    },
  };
}

export function serializePromoBar(value: unknown) {
  const v = obj(value);
  return { active: bool(v.active), text: text(v.text) };
}

export function serializeShippingRules(value: unknown) {
  const v = obj(value);
  return {
    thresholdCents: int(v.threshold_cents, 1500000),
    flatCents: int(v.flat_cents, 50000),
    expressCents: int(v.express_cents, 150000),
  };
}

export function serializeShippingBanner(value: unknown) {
  const v = obj(value);
  return {
    title: text(v.title, "Free shipping"),
    subtitle: text(v.subtitle, ""),
    ctaLabel: nullableText(v.cta_label),
    ctaUrl: nullableText(v.cta_url),
  };
}

export function serializeShowcase(value: unknown) {
  const v = obj(value);
  const productId = v.product_id ?? v.productId ?? null;
  return { productId: productId == null ? null : int(productId) };
}

export function serializeFooter(value: unknown) {
  const v = obj(value);
  const social = obj(v.social);
  return {
    blurb: text(v.blurb, ""),
    social: {
      instagram: text(social.instagram),
      tiktok: text(social.tiktok),
      x: text(social.x),
      youtube: text(social.youtube),
      pinterest: text(social.pinterest),
    },
  };
}

/**
 * `menu_feature.image` is stored by the CMS as a media reference
 * (`{ key, alt, width, height }`). Older rows may carry a public image shape
 * (`{ url, ... }`) instead, so accept both — a valid image must never disappear
 * because of the shape it was written in.
 */
export function serializeMenuFeatureImage(value: unknown): ImageRef | null {
  const image = obj(value);
  const key = typeof image.key === "string" && image.key ? image.key : null;
  if (key) {
    return serializeImage({
      key,
      alt: nullableText(image.alt),
      width: image.width == null ? null : int(image.width),
      height: image.height == null ? null : int(image.height),
    });
  }
  const url = typeof image.url === "string" && image.url ? image.url : null;
  if (!url) return null;
  return {
    url,
    alt: nullableText(image.alt),
    width: image.width == null ? null : int(image.width),
    height: image.height == null ? null : int(image.height),
  };
}

export function serializeMenuFeature(value: unknown) {
  const v = obj(value);
  return {
    eyebrow: nullableText(v.eyebrow),
    title: nullableText(v.title),
    url: nullableText(v.url),
    image: serializeMenuFeatureImage(v.image),
  };
}

/** The public settings payload shared by `/api/home` and `/api/settings/public`. */
export function serializeSettings(settings: SettingsValues) {
  return {
    store: serializeStore(settings.store),
    promoBar: serializePromoBar(settings.promo_bar),
    shipping: serializeShippingRules(settings.shipping),
    shippingBanner: serializeShippingBanner(settings.shipping_banner),
    showcase: serializeShowcase(settings.showcase),
    footer: serializeFooter(settings.footer),
    menuFeature: serializeMenuFeature(settings.menu_feature),
  };
}

/* ------------------------------------------------------------------ *
 * Homepage redesign (spec §8) — all new keys are camelCase
 * ------------------------------------------------------------------ */

/** CMS-owned fallback image for products with no media attached. */
export function serializeProductPlaceholder(value: unknown, image: ImageRef | null = null) {
  const v = obj(value);
  return {
    mediaId: nullableText(v.mediaId),
    alt: nullableText(v.alt) ?? "",
    image,
  };
}

export function serializeAnnouncement(value: unknown) {
  const v = obj(value);
  return {
    active: v.active !== false,
    text: text(v.text),
    badge: nullableText(v.badge) ?? "",
    linkLabel: nullableText(v.linkLabel) ?? "",
    linkUrl: nullableText(v.linkUrl) ?? "",
  };
}

export function serializeNav(value: unknown) {
  const list = Array.isArray(value) ? value : [];
  return list
    .filter((item) => item && typeof item === "object")
    .slice(0, 6)
    .map((raw, index) => {
      const item = raw as Record<string, unknown>;
      return {
        id: text(item.id, `link-${index}`),
        type: item.type === "categories" ? "categories" : "link",
        label: text(item.label, "Link"),
        url: nullableText(item.url) ?? (item.type === "categories" ? "/shop" : ""),
        active: item.active !== false,
      };
    });
}

export function serializeHomeSections(value: unknown) {
  const v = obj(value);
  const arrivals = obj(v.newArrivals);
  const collections = obj(v.collections);
  return {
    newArrivals: {
      title: text(arrivals.title, "New Arrivals"),
      subtitle: nullableText(arrivals.subtitle) ?? "",
      limit: Math.min(12, Math.max(4, int(arrivals.limit, 8))),
      ctaLabel: text(arrivals.ctaLabel, "See All"),
      ctaUrl: text(arrivals.ctaUrl, "/new"),
    },
    collections: {
      title: text(collections.title, "Featured Collections"),
      subtitle: nullableText(collections.subtitle) ?? "",
    },
  };
}

export function serializePromoBanner(value: unknown, image: ImageRef | null = null) {
  const v = obj(value);
  return {
    active: v.active !== false,
    layout: v.layout === "image-right" ? "image-right" : "image-left",
    theme: v.theme === "dark" ? "dark" : "light",
    image,
    title: text(v.title),
    body: nullableText(v.body) ?? "",
    kicker: nullableText(v.kicker) ?? "",
    bigText: nullableText(v.bigText) ?? "",
    ctaLabel: nullableText(v.ctaLabel) ?? "",
    ctaUrl: nullableText(v.ctaUrl) ?? "",
  };
}

export function serializeNewsletter(value: unknown, image: ImageRef | null = null) {
  const v = obj(value);
  return {
    showBand: v.showBand !== false,
    title: text(v.title, "Sign Up to Our Newsletter"),
    subtitle: nullableText(v.subtitle) ?? "",
    placeholder: text(v.placeholder, "Enter your email"),
    buttonLabel: text(v.buttonLabel, "Submit"),
    successMessage: text(v.successMessage, "Thanks for subscribing!"),
    image,
  };
}

export function serializeFooterV2(value: unknown, wordmarkImage: ImageRef | null = null) {
  const v = mergeFooterDefaults(value) as Record<string, any>;
  const columns = Array.isArray(v.columns) ? v.columns : [];
  const social = obj(v.social);
  const newsletter = obj(v.newsletter);
  const wordmark = obj(v.wordmark);
  return {
    blurb: text(v.blurb),
    columns: columns
      .filter((column) => column && typeof column === "object")
      .map((raw, index) => {
        const column = raw as Record<string, unknown>;
        const links = Array.isArray(column.links) ? column.links : [];
        return {
          id: text(column.id, `col-${index}`),
          title: text(column.title, "Links"),
          type: column.type === "categories" ? "categories" : "links",
          links: links
            .filter((link) => link && typeof link === "object")
            .map((rawLink) => {
              const link = rawLink as Record<string, unknown>;
              return { label: text(link.label), url: text(link.url) };
            }),
        };
      }),
    social: {
      facebook: text(social.facebook),
      instagram: text(social.instagram),
      youtube: text(social.youtube),
      x: text(social.x),
      tiktok: text(social.tiktok),
      pinterest: text(social.pinterest),
    },
    phone: nullableText(v.phone) ?? "",
    // {year} is substituted server-side so the storefront never parses templates.
    copyright: text(v.copyright, "© {year} Afreak. All rights reserved.")
      .replace(/\{year\}/g, String(new Date().getFullYear())),
    showCurrency: v.showCurrency !== false,
    newsletter: {
      headline: text(newsletter.headline, DEFAULT_FOOTER.newsletter.headline),
      placeholder: text(newsletter.placeholder, DEFAULT_FOOTER.newsletter.placeholder),
      consentLabel: text(newsletter.consentLabel, DEFAULT_FOOTER.newsletter.consentLabel),
      consentRequired: newsletter.consentRequired !== false,
      successMessage: text(newsletter.successMessage, DEFAULT_FOOTER.newsletter.successMessage),
    },
    wordmark: {
      source: wordmark.source === "image" ? "image" : "text",
      text: text(wordmark.text, DEFAULT_FOOTER.wordmark.text).slice(0, 14),
      image: wordmarkImage,
      crop: Math.min(0.3, Math.max(0, Number(wordmark.crop ?? DEFAULT_FOOTER.wordmark.crop))),
    },
  };
}

export function serializeBrand(
  value: unknown,
  logo: ImageRef | null = null,
  logoLight: ImageRef | null = null,
) {
  const v = obj(value);
  return {
    name: text(v.name, "AFREAK"),
    logo,
    logoLight,
  };
}

export function serializeListingPages(value: unknown) {
  const v = obj(value);
  const page = (raw: unknown, title: string) => {
    const item = obj(raw);
    return { title: text(item.title, title), subtitle: nullableText(item.subtitle) ?? "" };
  };
  return { new: page(v.new, "New Arrivals"), promotions: page(v.promotions, "Promotions") };
}

export type CollectionRow = {
  id: number;
  label: string;
  link_url: string | null;
  category_slug: string | null;
  button_label: string | null;
  media_key?: string | null;
  media_alt?: string | null;
  media_w?: number | null;
  media_h?: number | null;
};

export function serializeCollectionTile(row: CollectionRow) {
  return {
    id: row.id,
    label: row.label,
    url: nullableText(row.link_url) ??
      (row.category_slug ? `/shop?category=${encodeURIComponent(row.category_slug)}` : "/shop"),
    buttonLabel: text(row.button_label, "Shop Now"),
    image: serializeImage({
      key: row.media_key,
      alt: row.media_alt,
      width: row.media_w,
      height: row.media_h,
    }),
  };
}
