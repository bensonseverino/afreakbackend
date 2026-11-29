import { Hono } from "hono";
import type { AppEnv } from "../../env";
import { ok } from "../../lib/http";
import { buildShell } from "../../lib/home";
import { setContentCache } from "../../middleware/cache";

const app = new Hono<AppEnv>();

/**
 * GET /shell — brand, announcement, nav, categories, footer and currency for
 * Navbar/Footer on every route. Deliberately small: no hero or product work.
 */
app.get("/", async (c) => {
  const shell = await buildShell(c.env);
  if (setContentCache(c, shell.version)) return c.body(null, 304);
  return ok(c, {
    version: shell.version,
    productPlaceholder: shell.productPlaceholder,
    brand: shell.brand,
    announcement: shell.announcement,
    nav: shell.nav,
    categories: shell.categories,
    footer: shell.footer,
    currency: shell.currency,
    listingPages: shell.listingPages,
  });
});

export default app;
