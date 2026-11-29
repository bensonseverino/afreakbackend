-- Footer redesign: consent tracking for newsletter signups. Additive only;
-- the footer itself works from code defaults without this migration.
ALTER TABLE subscribers ADD COLUMN consent_at TEXT;

-- Persist the new footer defaults only when the footer has no newsletter block
-- yet, so an owner's existing footer content is never overwritten.
UPDATE settings
   SET value_json = json_set(
         value_json,
         '$.newsletter', json('{"headline":"Stay up to date with our new arrivals, trends and promotions.","placeholder":"Email address","consentLabel":"I agree to the {privacy}","consentRequired":true,"successMessage":"Thanks for subscribing!"}'),
         '$.wordmark', json('{"source":"text","text":"Afreak","mediaId":null,"crop":0.16}')
       )
 WHERE key = 'footer' AND json_extract(value_json, '$.newsletter') IS NULL;

INSERT INTO settings (key, value_json) VALUES ('content_version', '1')
  ON CONFLICT(key) DO UPDATE SET value_json = CAST(CAST(value_json AS INTEGER) + 1 AS TEXT);
