# Homepage content model (redesign spec §10)

One map for humans and agents: every homepage field, where it is stored, which
API field serves it, and where it is edited. **Design System v2 wins over older
specs for the homepage, header, footer, nav and page list.**

| Section | Stored in | Public API field | Admin editor |
|---|---|---|---|
| Product placeholder | `settings.product_placeholder` + `media` | `productPlaceholder`, `shell.productPlaceholder` | Homepage → Product placeholder |
| Announcement bar | `settings.announcement` | `announcement`, `shell.announcement` | Homepage → Announcement bar |
| Navigation | `settings.nav` | `nav`, `shell.nav` | Homepage → Navigation |
| Brand / wordmark | `settings.brand` + `media` | `brand`, `shell.brand` | Homepage → Brand |
| Hero slides | `hero_slides` (+ `media` ×2) | `hero[]` (overlayPct, textTheme, mobileImage) | Homepage → Hero slides |
| New Arrivals copy | `settings.home_sections.newArrivals` | `newArrivals.{title,subtitle,limit,ctaLabel,ctaUrl}` | Homepage → New Arrivals |
| New Arrivals products | `products.is_new`, `new_sort`, `badge_text`, `has_discount` | `newArrivals.items[]` | Product editor → New / New order / Badge text |
| Promo banner | `settings.promo_banner` + `media` | `promoBanner` | Homepage → Promo banner |
| Featured Collections | `home_collections` + `media` + `categories` | `collections.tiles[]` | Homepage → Featured Collections |
| Newsletter band | `settings.newsletter` + `media` | `newsletter` | Homepage → Newsletter; Subscribers |
| Footer | `settings.footer` | `footer`, `shell.footer` | Homepage → Footer |
| Footer newsletter block | `settings.footer.newsletter` | `footer.newsletter` (headline, placeholder, consent, success) | Homepage → Footer → Newsletter block |
| Footer wordmark | `settings.footer.wordmark` + `media` | `footer.wordmark.{source,text,image,crop}` (default `Afreak`) | Homepage → Footer → Giant wordmark |
| Homepage band toggle | `settings.newsletter.showBand` | `newsletter.showBand` | Homepage → Newsletter → Show band on homepage |
| Newsletter consent | `subscribers.consent_at` | `source: "footer"` submit requires `consent` | Admin → Subscribers (Consent column) |
| Listing headers | `settings.listing_pages` | `listingPages`, `shell.listingPages` | Homepage → Listing pages |
| Currency label | `settings.currency` | `currency` | Settings → Currency |

## Rules

- `GET /api/home` returns the whole homepage + an embedded `shell`;
  `GET /api/shell` returns the lightweight subset used by Navbar/Footer on
  every route. Both share `server/lib/home.ts` — no duplicated queries.
- All public keys are camelCase. Arrays are always arrays; images are
  `{url, alt, width, height}` or `null`; `{year}` in copyright is substituted
  server-side.
- Removed keys: `featured`, `showcase`, `lookbook`, `shippingBanner`,
  `promoBar`, `menuFeature`. The DB rows/settings remain for rollback.
- Removed pages redirect to `/`: Blog, Find Store, Lookbook, About, Journal,
  Sustainability, Custom Print, Size Guide. The PDP size-guide and custom-print
  **modals** are features, not pages, and stay.
- Validation lives once in `shared/homeSchemas.js`; the admin forms and the API
  use the same schemas. `shared/homeContract.js` documents the response.
- Every admin write bumps `settings.content_version`; public endpoints derive
  their ETag from it, so a save is visible after one revalidation.

## Applying the migration

```bash
npm run db:migrate:local
# take a backup first, then:
npm run db:migrate:remote
npm run db:recalc          # or db:recalc:remote — fills has_discount
```

Migration `0012_homepage_redesign.sql` is additive: no tables or columns are
dropped. Rollback = redeploy the previous Pages deployment.
