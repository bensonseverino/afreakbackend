/**
 * Public homepage contract — JSDoc typedefs shared by the API and the CMS.
 * Runtime validation lives in `homeSchemas.js`; this file is documentation
 * that both JavaScript and TypeScript tooling can read.
 *
 * @typedef {{url: string|null, alt: string|null, width: number|null, height: number|null}} ImageRef
 * @typedef {{id: number, slug: string, name: string, priceCents: number, priceToCents: number,
 *            hasPriceRange: boolean, image: ImageRef|null, image2: ImageRef|null,
 *            colors: Array<{id: number|null, name: string, slug: string, hex: string, image: ImageRef|null}>,
 *            badge: {label: string, tone: string}|null, isNew: boolean, soldOut: boolean}} ProductCard
 * @typedef {{id: number, title: string, subtitle: string|null, ctaLabel: string|null,
 *            ctaUrl: string|null, overlayPct: number, textTheme: 'light'|'dark',
 *            image: ImageRef|null, mobileImage: ImageRef|null}} HeroSlide
 * @typedef {{id: string, type: 'categories'|'link', label: string, url: string}} NavItem
 * @typedef {{slug: string, name: string, count: number, image: ImageRef|null}} CategoryRef
 * @typedef {{id: number, label: string, url: string, buttonLabel: string, image: ImageRef|null}} CollectionTile
 * @typedef {{active: boolean, text: string, badge: string, linkLabel: string, linkUrl: string}} Announcement
 * @typedef {{active: boolean, layout: 'image-left'|'image-right', theme: 'light'|'dark',
 *            image: ImageRef|null, title: string, body: string, kicker: string,
 *            bigText: string, ctaLabel: string, ctaUrl: string}} PromoBanner
 * @typedef {{title: string, subtitle: string, placeholder: string, buttonLabel: string,
 *            successMessage: string, image: ImageRef|null}} Newsletter
 * @typedef {{blurb: string, columns: Array<{id: string, title: string, type: string,
 *            links?: Array<{label: string, url: string}>}>, social: Record<string,string>,
 *            phone: string, copyright: string, showCurrency: boolean}} Footer
 *
 * @typedef {Object} HomeResponse
 * @property {number} version
 * @property {{name: string, logo: ImageRef|null, logoLight: ImageRef|null}} brand
 * @property {Announcement} announcement
 * @property {NavItem[]} nav
 * @property {CategoryRef[]} categories
 * @property {HeroSlide[]} hero
 * @property {{title: string, subtitle: string, ctaLabel: string, ctaUrl: string, items: ProductCard[]}} newArrivals
 * @property {PromoBanner} promoBanner
 * @property {{title: string, subtitle: string, tiles: CollectionTile[]}} collections
 * @property {Newsletter} newsletter
 * @property {Footer} footer
 * @property {{code: string, locale: string}} currency
 * @property {{new: {title: string, subtitle: string}, promotions: {title: string, subtitle: string}}} listingPages
 *
 * @typedef {Omit<HomeResponse, 'hero'|'newArrivals'|'promoBanner'|'collections'|'newsletter'>} ShellResponse
 */

export {};
