import { Hono } from "hono";
import type { AppEnv } from "../../env";
import paystack from "./paystack";

/** Machine-to-machine webhooks: authenticated by provider signature, not sessions. */
const app = new Hono<AppEnv>();
app.route("/", paystack);

export default app;
