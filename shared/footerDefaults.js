/**
 * Footer defaults (footer redesign v1.1).
 *
 * The serializer deep-merges these over whatever is stored in `settings.footer`,
 * so an older database with no new keys still renders a complete footer.
 */
export const DEFAULT_FOOTER = {
  blurb: '',
  columns: [
    { id: 'cat', title: 'Categories', type: 'categories', links: [] },
    {
      id: 'care',
      title: 'Customer Care',
      type: 'links',
      links: [
        { label: 'FAQ', url: '/faq' },
        { label: 'Shipping', url: '/shipping-returns#shipping' },
        { label: 'Order Status', url: '/account/orders' },
        { label: 'Returns & Exchanges', url: '/shipping-returns#returns' },
      ],
    },
    {
      id: 'company',
      title: 'Company',
      type: 'links',
      links: [
        { label: 'Privacy Policy', url: '/privacy' },
        { label: 'Support', url: '/contact' },
        { label: 'Terms & Conditions', url: '/terms' },
      ],
    },
  ],
  social: { facebook: '', instagram: '', youtube: '', x: '', tiktok: '', pinterest: '' },
  phone: '',
  copyright: '© {year} Afreak. All rights reserved.',
  showCurrency: true,
  newsletter: {
    headline: 'Stay up to date with our new arrivals, trends and promotions.',
    placeholder: 'Email address',
    consentLabel: 'I agree to the {privacy}',
    consentRequired: true,
    successMessage: 'Thanks for subscribing!',
  },
  wordmark: { source: 'text', text: 'AFREAK', mediaId: null, crop: 0.16 },
};

/** Small recursive merge used by the API serializer and admin defaults. */
export function mergeFooterDefaults(stored) {
  if (!stored || typeof stored !== 'object' || Array.isArray(stored)) return { ...DEFAULT_FOOTER };
  const merged = { ...DEFAULT_FOOTER, ...stored };
  merged.newsletter = { ...DEFAULT_FOOTER.newsletter, ...(stored.newsletter ?? {}) };
  merged.wordmark = { ...DEFAULT_FOOTER.wordmark, ...(stored.wordmark ?? {}) };
  merged.social = { ...DEFAULT_FOOTER.social, ...(stored.social ?? {}) };
  if (!Array.isArray(merged.columns) || !merged.columns.length) {
    merged.columns = DEFAULT_FOOTER.columns;
  }
  return merged;
}
