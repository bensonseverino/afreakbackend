import { Hono } from "hono";
import type { Context } from "hono";
import { z } from "zod";
import type { AppEnv } from "../../env";
import { all, batch, first, run } from "../../lib/db";
import { ApiError, ok } from "../../lib/http";
import { parseJson, cleanText } from "../../lib/validate";
import { imageShape } from "../../lib/media";
import { touchContentStatement } from "../../lib/contentVersion";
import { setNoStore } from "../../middleware/cache";
import { getSetting, putSetting } from "../../lib/settings";
import {
  heroSlideSchema,
  collectionSchema,
  homeSettingsSchemas,
} from "../../../shared/homeSchemas.js";

const app = new Hono<AppEnv>();

/** GET /admin/content — hero slides + lookbook for the homepage editor. */
app.get("/", async (c) => {
  setNoStore(c);
  const [heroes, lookbook] = await Promise.all([
    all<Record<string, unknown>>(
      c.env.DB,
      `SELECT h.*, m.key, m.alt, m.width, m.height,
              mm.key AS mobile_key, mm.alt AS mobile_alt,
              mm.width AS mobile_width, mm.height AS mobile_height
         FROM hero_slides h
         LEFT JOIN media m ON m.id = h.media_id
         LEFT JOIN media mm ON mm.id = h.mobile_media_id
        ORDER BY h.sort, h.id`,
    ),
    all<Record<string, unknown>>(
      c.env.DB,
      `SELECT li.*, m.key, m.alt, m.width, m.height
         FROM lookbook_items li JOIN media m ON m.id = li.media_id
        ORDER BY li.sort, li.id`,
    ),
  ]);

  return ok(c, {
    heroSlides: heroes.map((h) => ({
      id: h.id,
      eyebrow: h.eyebrow,
      title: h.title,
      subtitle: h.subtitle,
      ctaLabel: h.cta_label,
      ctaUrl: h.cta_url,
      mediaId: h.media_id,
      image: imageShape(
        h.key ? { key: h.key as string, alt: h.alt as string | null, width: h.width as number | null, height: h.height as number | null } : null,
      ),
      mobileMediaId: h.mobile_media_id,
      mobileImage: imageShape(
        h.mobile_key ? { key: h.mobile_key as string, alt: h.mobile_alt as string | null, width: h.mobile_width as number | null, height: h.mobile_height as number | null } : null,
      ),
      overlayPct: h.overlay_pct ?? 40,
      textTheme: h.text_theme ?? "light",
      sort: h.sort,
      active: !!h.active,
    })),
    lookbook: lookbook.map((l) => ({
      id: l.id,
      mediaId: l.media_id,
      caption: l.caption,
      linkUrl: l.link_url,
      image: imageShape({
        key: l.key as string,
        alt: l.alt as string | null,
        width: l.width as number | null,
        height: l.height as number | null,
      }),
      sort: l.sort,
      active: !!l.active,
    })),
  });
});

// --- Hero slides -----------------------------------------------------------

const heroSchema = heroSlideSchema;

app.post("/hero", async (c) => {
  setNoStore(c);
  const b = await parseJson(c, heroSchema);
  const count = await first<{ n: number }>(c.env.DB, "SELECT COUNT(*) AS n FROM hero_slides");
  if (Number(count?.n ?? 0) >= 5) throw ApiError.conflict("Maximum of 5 hero slides");

  const res = await run(
    c.env.DB,
    `INSERT INTO hero_slides (eyebrow, title, subtitle, cta_label, cta_url, media_id,
                              mobile_media_id, overlay_pct, text_theme, sort, active)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      b.eyebrow ?? null,
      cleanText(b.title, 80),
      b.subtitle ?? null,
      b.ctaLabel ?? null,
      b.ctaUrl ?? null,
      b.mediaId ?? null,
      b.mobileMediaId ?? null,
      b.overlayPct ?? 40,
      b.textTheme ?? "light",
      b.sort ?? 0,
      b.active === false ? 0 : 1,
    ],
  );
  return ok(c, { id: res.meta.last_row_id });
});

app.put("/hero/:id", async (c) => {
  setNoStore(c);
  const id = Number(c.req.param("id"));
  const b = await parseJson(c, heroSchema);
  await run(
    c.env.DB,
    `UPDATE hero_slides SET eyebrow = ?, title = ?, subtitle = ?, cta_label = ?, cta_url = ?,
            media_id = ?, mobile_media_id = ?, overlay_pct = ?, text_theme = ?,
            sort = ?, active = ? WHERE id = ?`,
    [
      b.eyebrow ?? null,
      cleanText(b.title, 80),
      b.subtitle ?? null,
      b.ctaLabel ?? null,
      b.ctaUrl ?? null,
      b.mediaId ?? null,
      b.mobileMediaId ?? null,
      b.overlayPct ?? 40,
      b.textTheme ?? "light",
      b.sort ?? 0,
      b.active === false ? 0 : 1,
      id,
    ],
  );
  return ok(c, { id });
});

const reorderHero = async (c: Context<AppEnv>) => {
  setNoStore(c);
  const body = await parseJson(c, z.object({ ids: z.array(z.coerce.number().int().positive()).max(20) }));
  await batch(c.env.DB, [
    ...body.ids.map((id, index) => ({ sql: "UPDATE hero_slides SET sort = ? WHERE id = ?", params: [index, id] })),
    touchContentStatement(),
  ]);
  return ok(c, { reordered: true });
};

// Both paths/verbs are kept: `/hero/reorder` (CMS) and `/hero-slides/reorder` (spec §7.1).
app.post("/hero/reorder", reorderHero);
app.put("/hero/reorder", reorderHero);
app.post("/hero-slides/reorder", reorderHero);
app.put("/hero-slides/reorder", reorderHero);

app.delete("/hero/:id", async (c) => {
  setNoStore(c);
  await run(c.env.DB, "DELETE FROM hero_slides WHERE id = ?", [Number(c.req.param("id"))]);
  return ok(c, { deleted: true });
});

// --- Lookbook --------------------------------------------------------------

const lookbookSchema = z.object({
  mediaId: z.string().min(1).max(80),
  caption: z.string().trim().max(120).nullable().optional(),
  linkUrl: z.string().trim().max(300).nullable().optional(),
  sort: z.coerce.number().int().optional(),
  active: z.boolean().optional(),
});

app.post("/lookbook", async (c) => {
  setNoStore(c);
  const b = await parseJson(c, lookbookSchema);
  const res = await run(
    c.env.DB,
    `INSERT INTO lookbook_items (media_id, caption, link_url, sort, active) VALUES (?, ?, ?, ?, ?)`,
    [b.mediaId, b.caption ?? null, b.linkUrl ?? null, b.sort ?? 0, b.active === false ? 0 : 1],
  );
  return ok(c, { id: res.meta.last_row_id });
});

app.put("/lookbook/:id", async (c) => {
  setNoStore(c);
  const id = Number(c.req.param("id"));
  const b = await parseJson(c, lookbookSchema);
  await run(
    c.env.DB,
    `UPDATE lookbook_items SET media_id = ?, caption = ?, link_url = ?, sort = ?, active = ? WHERE id = ?`,
    [b.mediaId, b.caption ?? null, b.linkUrl ?? null, b.sort ?? 0, b.active === false ? 0 : 1, id],
  );
  return ok(c, { id });
});

const reorderLookbook = async (c: Context<AppEnv>) => {
  setNoStore(c);
  const body = await parseJson(c, z.object({ ids: z.array(z.coerce.number().int().positive()).max(50) }));
  await batch(c.env.DB, [
    ...body.ids.map((id, index) => ({ sql: "UPDATE lookbook_items SET sort = ? WHERE id = ?", params: [index, id] })),
    touchContentStatement(),
  ]);
  return ok(c, { reordered: true });
};

app.post("/lookbook/reorder", reorderLookbook);
app.put("/lookbook/reorder", reorderLookbook);
app.post("/lookbook-items/reorder", reorderLookbook);
app.put("/lookbook-items/reorder", reorderLookbook);

app.delete("/lookbook/:id", async (c) => {
  setNoStore(c);
  await run(c.env.DB, "DELETE FROM lookbook_items WHERE id = ?", [Number(c.req.param("id"))]);
  return ok(c, { deleted: true });
});

// --- Featured collections (bento tiles) ----------------------------------

app.get("/collections", async (c) => {
  setNoStore(c);
  const rows = await all<Record<string, unknown>>(
    c.env.DB,
    `SELECT hc.*, c.slug AS category_slug,
            m.key, m.alt, m.width, m.height
       FROM home_collections hc
       LEFT JOIN categories c ON c.id = hc.category_id
       LEFT JOIN media m ON m.id = hc.media_id
      ORDER BY hc.sort ASC, hc.id ASC LIMIT 12`,
  );
  return ok(c, {
    collections: rows.map((row) => ({
      id: row.id,
      label: row.label,
      categoryId: row.category_id,
      categorySlug: row.category_slug,
      linkUrl: row.link_url,
      mediaId: row.media_id,
      image: imageShape(
        row.key ? { key: row.key as string, alt: row.alt as string | null, width: row.width as number | null, height: row.height as number | null } : null,
      ),
      buttonLabel: row.button_label,
      sort: row.sort,
      active: !!row.active,
    })),
  });
});

app.post("/collections", async (c) => {
  setNoStore(c);
  const b = await parseJson(c, collectionSchema);
  const total = await first<{ n: number }>(c.env.DB, "SELECT COUNT(*) AS n FROM home_collections");
  if (Number(total?.n ?? 0) >= 12) throw ApiError.conflict("Maximum of 12 collection tiles");
  const res = await run(
    c.env.DB,
    `INSERT INTO home_collections (label, category_id, link_url, media_id, button_label, sort, active)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [
      cleanText(b.label, 60),
      b.categoryId ?? null,
      b.linkUrl ?? null,
      b.mediaId ?? null,
      b.buttonLabel ?? "Shop Now",
      b.sort ?? 0,
      b.active === false ? 0 : 1,
    ],
  );
  return ok(c, { id: res.meta.last_row_id });
});

app.put("/collections/:id", async (c) => {
  setNoStore(c);
  const id = Number(c.req.param("id"));
  const b = await parseJson(c, collectionSchema);
  await run(
    c.env.DB,
    `UPDATE home_collections SET label = ?, category_id = ?, link_url = ?, media_id = ?,
            button_label = ?, sort = ?, active = ? WHERE id = ?`,
    [
      cleanText(b.label, 60),
      b.categoryId ?? null,
      b.linkUrl ?? null,
      b.mediaId ?? null,
      b.buttonLabel ?? "Shop Now",
      b.sort ?? 0,
      b.active === false ? 0 : 1,
      id,
    ],
  );
  return ok(c, { id });
});

const reorderCollections = async (c: Context<AppEnv>) => {
  setNoStore(c);
  const body = await parseJson(c, z.object({ ids: z.array(z.coerce.number().int().positive()).max(20) }));
  await batch(c.env.DB, [
    ...body.ids.map((id, index) => ({ sql: "UPDATE home_collections SET sort = ? WHERE id = ?", params: [index, id] })),
    touchContentStatement(),
  ]);
  return ok(c, { reordered: true });
};
app.post("/collections/reorder", reorderCollections);
app.put("/collections/reorder", reorderCollections);

app.delete("/collections/:id", async (c) => {
  setNoStore(c);
  await run(c.env.DB, "DELETE FROM home_collections WHERE id = ?", [Number(c.req.param("id"))]);
  return ok(c, { deleted: true });
});

// --- Validated homepage settings ------------------------------------------

/** GET/PUT /admin/content/settings/:key — only keys owned by the homepage UI. */
app.get("/settings/:key", async (c) => {
  setNoStore(c);
  const key = c.req.param("key");
  if (!(key in homeSettingsSchemas)) throw ApiError.notFound("Unknown homepage settings key");
  return ok(c, await getSetting(c.env, key));
});

app.put("/settings/:key", async (c) => {
  setNoStore(c);
  const key = c.req.param("key");
  const schema = homeSettingsSchemas[key as keyof typeof homeSettingsSchemas];
  if (!schema) throw ApiError.notFound("Unknown homepage settings key");
  const raw = await c.req.json().catch(() => null);
  const parsed = schema.safeParse(raw);
  if (!parsed.success) throw ApiError.validation(
    Object.fromEntries(parsed.error.issues.map((issue) => [issue.path.join(".") || "_", issue.message])),
  );
  await putSetting(c.env, key, parsed.data);
  return ok(c, parsed.data);
});

export default app;
