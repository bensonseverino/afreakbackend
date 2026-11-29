-- CMS-editable placement image for products (and other image slots) that have
-- no media attached. Additive: one settings key, nothing dropped.
--
-- Upload the fallback image in /admin/homepage → Product placeholder.

INSERT INTO settings (key, value_json) VALUES
  ('product_placeholder', '{"mediaId":null,"alt":""}')
ON CONFLICT(key) DO NOTHING;

-- Revalidate public caches after the new setting appears.
INSERT INTO settings (key, value_json) VALUES ('content_version', '1')
  ON CONFLICT(key) DO UPDATE SET value_json = CAST(CAST(value_json AS INTEGER) + 1 AS TEXT);
