/**
 * Shared zod contracts for the homepage redesign (spec §7).
 *
 * One definition is used by the API (write validation) and by the admin CMS
 * (`/admin/homepage`), so a field can never be accepted by one and rejected by
 * the other. All public values are camelCase; stored setting objects use the
 * same shape (the serializers only substitute image URLs).
 */
import { z } from 'zod';

const url = z
  .string()
  .trim()
  .max(300)
  .refine(
    (value) => !value || value.startsWith('/') || /^https?:\/\//i.test(value),
    'Use /internal-path or https://example.com',
  );

const optionalUrl = url.nullable().optional().default('');
const mediaRef = z
  .object({
    key: z.string().max(120).nullable().optional(),
    url: z.string().max(400).nullable().optional(),
    alt: z.string().max(200).nullable().optional(),
    width: z.number().int().nullable().optional(),
    height: z.number().int().nullable().optional(),
  })
  .nullable()
  .optional();

const mediaId = z.string().max(80).nullable().optional();

export const announcementSchema = z.object({
  active: z.boolean().default(true),
  text: z.string().trim().max(120).default(''),
  badge: z.string().trim().max(12).nullable().optional().default(''),
  linkLabel: z.string().trim().max(60).nullable().optional().default(''),
  linkUrl: optionalUrl,
});

export const navSchema = z
  .array(
    z.object({
      id: z.string().trim().max(60).optional(),
      type: z.enum(['categories', 'link']).default('link'),
      label: z.string().trim().min(1).max(40),
      url: url.optional().default(''),
      active: z.boolean().default(true),
    }),
  )
  .max(6)
  .refine(
    (items) => items.some((item) => item.type === 'categories'),
    'A Categories entry is required',
  );

export const homeSectionsSchema = z.object({
  newArrivals: z.object({
    title: z.string().trim().max(80).default('New Arrivals'),
    subtitle: z.string().trim().max(220).nullable().optional().default(''),
    limit: z.number().int().min(4).max(12).default(8),
    ctaLabel: z.string().trim().max(40).default('See All'),
    ctaUrl: url.default('/new'),
  }),
  collections: z.object({
    title: z.string().trim().max(80).default('Featured Collections'),
    subtitle: z.string().trim().max(220).nullable().optional().default(''),
  }),
});

export const promoBannerSchema = z.object({
  active: z.boolean().default(true),
  layout: z.enum(['image-left', 'image-right']).default('image-left'),
  theme: z.enum(['light', 'dark']).default('light'),
  mediaId,
  image: mediaRef,
  title: z.string().trim().max(160).default(''),
  body: z.string().trim().max(400).nullable().optional().default(''),
  kicker: z.string().trim().max(80).nullable().optional().default(''),
  bigText: z.string().trim().max(8).nullable().optional().default(''),
  ctaLabel: z.string().trim().max(40).nullable().optional().default(''),
  ctaUrl: optionalUrl,
});

export const newsletterSchema = z.object({
  showBand: z.boolean().default(true),
  title: z.string().trim().max(120).default('Sign Up to Our Newsletter'),
  subtitle: z.string().trim().max(300).nullable().optional().default(''),
  placeholder: z.string().trim().max(80).default('Enter your email'),
  buttonLabel: z.string().trim().max(40).default('Submit'),
  successMessage: z.string().trim().max(200).default('Thanks for subscribing!'),
  mediaId,
  image: mediaRef,
});

const footerLink = z.object({ label: z.string().trim().min(1).max(60), url: url });

export const footerSchema = z.object({
  blurb: z.string().trim().max(400).default(''),
  columns: z
    .array(
      z.object({
        id: z.string().trim().max(40).optional(),
        title: z.string().trim().min(1).max(40),
        type: z.enum(['categories', 'links']).default('links'),
        links: z.array(footerLink).max(20).optional().default([]),
      }),
    )
    .max(6)
    .default([]),
  social: z
    .object({
      facebook: url, instagram: url, youtube: url, x: url, tiktok: url, pinterest: url,
    })
    .partial()
    .default({}),
  phone: z.string().trim().max(60).nullable().optional().default(''),
  copyright: z.string().trim().max(160).default('© {year} Afreak. All rights reserved.'),
  showCurrency: z.boolean().default(true),
  newsletter: z.object({
    headline: z.string().trim().max(140).default('Stay up to date with our new arrivals, trends and promotions.'),
    placeholder: z.string().trim().max(40).default('Email address'),
    consentLabel: z.string().trim().max(160).default('I agree to the {privacy}'),
    consentRequired: z.boolean().default(true),
    successMessage: z.string().trim().max(120).default('Thanks for subscribing!'),
  }).superRefine((value, ctx) => {
    if (value.consentRequired && !value.consentLabel.includes('{privacy}')) {
      ctx.addIssue({ code: 'custom', path: ['consentLabel'], message: 'Include {privacy} in the consent label' });
    }
  }),
  wordmark: z.object({
    source: z.enum(['text', 'image']).default('text'),
    text: z.string().trim().min(1).max(14).default('Afreak'),
    mediaId,
    image: mediaRef,
    crop: z.number().min(0).max(0.3).default(0.16),
  }),
});

export const brandSchema = z.object({
  name: z.string().trim().min(1).max(60).default('AFREAK'),
  logoMediaId: mediaId,
  logoLightMediaId: mediaId,
});

/** Fallback image shown where a product (or other slot) has no media. */
export const productPlaceholderSchema = z.object({
  mediaId,
  image: mediaRef,
  alt: z.string().trim().max(200).nullable().optional().default(''),
});

const listingPage = z.object({
  title: z.string().trim().max(80).default(''),
  subtitle: z.string().trim().max(220).nullable().optional().default(''),
});

export const listingPagesSchema = z.object({
  new: listingPage.default({ title: 'New Arrivals', subtitle: '' }),
  promotions: listingPage.default({ title: 'Promotions', subtitle: '' }),
});

/** key → schema: the API rejects writes for keys that are not in this map. */
export const homeSettingsSchemas = {
  product_placeholder: productPlaceholderSchema,
  announcement: announcementSchema,
  nav: navSchema,
  home_sections: homeSectionsSchema,
  promo_banner: promoBannerSchema,
  newsletter: newsletterSchema,
  footer: footerSchema,
  brand: brandSchema,
  listing_pages: listingPagesSchema,
};

/** Admin hero payload (extends the existing hero editor). */
export const heroSlideSchema = z.object({
  eyebrow: z.string().trim().max(80).nullable().optional(),
  title: z.string().trim().min(1).max(80),
  subtitle: z.string().trim().max(220).nullable().optional(),
  ctaLabel: z.string().trim().max(60).nullable().optional(),
  ctaUrl: optionalUrl,
  mediaId: z.string().max(80).nullable().optional(),
  mobileMediaId: z.string().max(80).nullable().optional(),
  overlayPct: z.number().int().min(0).max(80).default(40),
  textTheme: z.enum(['light', 'dark']).default('light'),
  sort: z.number().int().optional(),
  active: z.boolean().optional(),
});

export const collectionSchema = z.object({
  label: z.string().trim().min(1).max(60),
  categoryId: z.number().int().positive().nullable().optional(),
  linkUrl: optionalUrl,
  mediaId,
  buttonLabel: z.string().trim().max(40).default('Shop Now'),
  sort: z.number().int().optional(),
  active: z.boolean().optional(),
});

export const reorderSchema = z.object({
  ids: z.array(z.number().int().positive()).max(20),
});
