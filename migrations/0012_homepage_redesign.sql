-- Homepage redesign (Jolt-style): additive schema + default CMS content.
--
-- Reversible: nothing is dropped. Legacy tables (lookbook_items) and settings
-- (promo_bar, shipping_banner, showcase, menu_feature) are intentionally kept
-- so the previous frontend keeps working after a rollback.
--
-- Back up before applying remotely:
--   npx wrangler d1 export afreak-db --remote --output=backup-before-homepage.sql

PRAGMA foreign_keys = ON;

-- ============================================================
-- HERO UPGRADES
-- ============================================================
ALTER TABLE hero_slides ADD COLUMN overlay_pct INTEGER NOT NULL DEFAULT 40
  CHECK (overlay_pct BETWEEN 0 AND 80);
ALTER TABLE hero_slides ADD COLUMN text_theme TEXT NOT NULL DEFAULT 'light'
  CHECK (text_theme IN ('light', 'dark'));
ALTER TABLE hero_slides ADD COLUMN mobile_media_id TEXT REFERENCES media(id) ON DELETE SET NULL;

-- ============================================================
-- PRODUCT FIELDS FOR CARDS / LISTINGS
-- ============================================================
ALTER TABLE products ADD COLUMN badge_text TEXT;
ALTER TABLE products ADD COLUMN new_sort INTEGER;
ALTER TABLE products ADD COLUMN has_discount INTEGER NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS idx_products_discount ON products(has_discount, status);
CREATE INDEX IF NOT EXISTS idx_products_new_sort ON products(is_new, new_sort, created_at);

-- Variant compare-at prices live in product_variants.compare_at_price_cents.
UPDATE products
   SET has_discount = 1
 WHERE old_price_cents IS NOT NULL
    OR id IN (
      SELECT product_id FROM product_variants
       WHERE compare_at_price_cents IS NOT NULL AND compare_at_price_cents > price_cents
    );

-- ============================================================
-- FEATURED COLLECTIONS (BENTO TILES)
-- ============================================================
CREATE TABLE IF NOT EXISTS home_collections (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  label TEXT NOT NULL,
  category_id INTEGER REFERENCES categories(id) ON DELETE SET NULL,
  link_url TEXT,
  media_id TEXT REFERENCES media(id) ON DELETE SET NULL,
  button_label TEXT NOT NULL DEFAULT 'Shop Now',
  sort INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS idx_home_collections ON home_collections(active, sort);

-- Seed the first six categories as tiles only when the table is empty.
INSERT INTO home_collections (label, category_id, media_id, sort)
SELECT c.name, c.id, c.image_media_id, c.sort
  FROM categories c
 WHERE NOT EXISTS (SELECT 1 FROM home_collections)
 ORDER BY c.sort, c.id
 LIMIT 6;

-- ============================================================
-- SETTINGS (defaults only; existing owner values survive)
-- ============================================================
INSERT INTO settings (key, value_json) VALUES
  ('announcement', '{"active":true,"text":"New season coming soon! 10% off for newsletter subscribers","badge":"New","linkLabel":"","linkUrl":""}'),
  ('nav', '[{"id":"categories","type":"categories","label":"Categories","active":true},{"id":"promotions","type":"link","label":"Promotions","url":"/promotions","active":true},{"id":"new","type":"link","label":"New","url":"/new","active":true}]'),
  ('home_sections', '{"newArrivals":{"title":"New Arrivals","subtitle":"Fresh drops, printed and ready to wear.","limit":8,"ctaLabel":"See All","ctaUrl":"/new"},"collections":{"title":"Featured Collections","subtitle":"Browse our collections and find the pieces that fit your style."}}'),
  ('promo_banner', '{"active":true,"layout":"image-left","theme":"light","mediaId":null,"title":"Find your perfect look in our latest sale","body":"Limited-time prices on selected pieces.","kicker":"Come and enjoy the sale!","bigText":"30%","ctaLabel":"Shop the Sale","ctaUrl":"/promotions"}'),
  ('newsletter', '{"title":"Sign Up to Our Newsletter","subtitle":"Get the latest drops and exclusive offers straight to your inbox.","placeholder":"Enter your email","buttonLabel":"Submit","successMessage":"Thanks for subscribing!","mediaId":null}'),
  ('footer', '{"blurb":"Custom-printed streetwear built on bold graphics, quality blanks and future-ready essentials.","columns":[{"id":"cat","title":"Categories","type":"categories"},{"id":"care","title":"Customer Care","type":"links","links":[{"label":"FAQ","url":"/faq"},{"label":"Shipping","url":"/shipping-returns#shipping"},{"label":"Order Status","url":"/account/orders"},{"label":"Returns & Exchanges","url":"/shipping-returns#returns"}]},{"id":"company","title":"Company","type":"links","links":[{"label":"Privacy Policy","url":"/privacy"},{"label":"Support","url":"/contact"},{"label":"Terms & Conditions","url":"/terms"}]}],"social":{"facebook":"","instagram":"","youtube":"","x":"","tiktok":"","pinterest":""},"phone":"","copyright":"© {year} Afreak. All rights reserved.","showCurrency":true}'),
  ('brand', '{"name":"AFREAK","logoMediaId":null,"logoLightMediaId":null}'),
  ('listing_pages', '{"new":{"title":"New Arrivals","subtitle":""},"promotions":{"title":"Promotions","subtitle":""}}')
ON CONFLICT(key) DO NOTHING;

-- Bump the version once so caches revalidate after the migration.
INSERT INTO settings (key, value_json) VALUES ('content_version', '1')
  ON CONFLICT(key) DO UPDATE SET value_json = CAST(CAST(value_json AS INTEGER) + 1 AS TEXT);
