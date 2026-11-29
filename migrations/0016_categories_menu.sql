-- Categories/collections menu: Hoodies, T-Shirts, Sweatshirts, Jackets,
-- Accessories, Art. Pants stays in the database (its products keep their
-- category) but is hidden from every storefront menu. Additive/reversible.

ALTER TABLE categories ADD COLUMN show_in_menu INTEGER NOT NULL DEFAULT 1;

-- Existing Outerwear products become Jackets; slugs in links are updated too.
UPDATE categories
   SET name = 'Jackets', slug = 'jackets', sort = 4
 WHERE slug = 'outerwear';
UPDATE home_collections SET label = 'Jackets' WHERE label = 'Outerwear';

-- Pants remains for existing products, but is no longer a menu/collection item.
UPDATE categories SET show_in_menu = 0 WHERE slug = 'pants';
DELETE FROM home_collections WHERE label = 'Pants';

-- New menu categories.
INSERT INTO categories (slug, name, sort, show_in_menu)
SELECT 'sweatshirts', 'Sweatshirts', 3, 1
 WHERE NOT EXISTS (SELECT 1 FROM categories WHERE slug = 'sweatshirts');
INSERT INTO categories (slug, name, sort, show_in_menu)
SELECT 'art', 'Art', 6, 1
 WHERE NOT EXISTS (SELECT 1 FROM categories WHERE slug = 'art');

-- Rebuild the six bento tiles in menu order (keeping any owner-uploaded images).
UPDATE home_collections SET sort = 2 WHERE label = 'T-Shirts';
UPDATE home_collections SET sort = 4 WHERE label = 'Jackets';
UPDATE home_collections SET sort = 5 WHERE label = 'Accessories';

INSERT INTO home_collections (label, category_id, link_url, button_label, sort, active)
SELECT 'Sweatshirts', c.id, NULL, 'Shop Now', 3, 1
  FROM categories c WHERE c.slug = 'sweatshirts'
  AND NOT EXISTS (SELECT 1 FROM home_collections WHERE label = 'Sweatshirts');
INSERT INTO home_collections (label, category_id, link_url, button_label, sort, active)
SELECT 'Art', c.id, NULL, 'Shop Now', 6, 1
  FROM categories c WHERE c.slug = 'art'
  AND NOT EXISTS (SELECT 1 FROM home_collections WHERE label = 'Art');

INSERT INTO settings (key, value_json) VALUES ('content_version', '1')
  ON CONFLICT(key) DO UPDATE SET value_json = CAST(CAST(value_json AS INTEGER) + 1 AS TEXT);
