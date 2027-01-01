/** Shared zod schema + serializer for `settings.payments`. */
import { z } from "zod";
import type { Env } from "../env";
import { getSetting } from "./settings";

export const PAYMENT_CHANNELS = [
  "card",
  "bank",
  "ussd",
  "qr",
  "mobile_money",
  "bank_transfer",
  "apple_pay",
  "google_pay",
] as const;

export const paymentsSettingsSchema = z.object({
  /** Empty array = use the channels enabled on the Paystack dashboard. */
  channels: z.array(z.enum(PAYMENT_CHANNELS)).max(8).default([]),
  paymentWindowMinutes: z.number().int().min(5).max(1440).default(60),
});

export type PaymentsSettings = z.infer<typeof paymentsSettingsSchema>;

export const DEFAULT_PAYMENTS_SETTINGS: PaymentsSettings = {
  channels: [],
  paymentWindowMinutes: 60,
};

/** Deep-merge over defaults so partial/legacy settings objects stay valid. */
export function serializePaymentsSettings(input: unknown): PaymentsSettings {
  const raw = input && typeof input === "object" ? (input as Record<string, unknown>) : {};
  const channels = Array.isArray(raw.channels)
    ? raw.channels.filter((c): c is PaymentsSettings["channels"][number] =>
        (PAYMENT_CHANNELS as readonly string[]).includes(String(c)),
      )
    : [];
  const minutes = Number(raw.paymentWindowMinutes);
  return {
    channels: [...new Set(channels)],
    paymentWindowMinutes:
      Number.isInteger(minutes) && minutes >= 5 && minutes <= 1440
        ? minutes
        : DEFAULT_PAYMENTS_SETTINGS.paymentWindowMinutes,
  };
}

export async function getPaymentsSettings(env: Env): Promise<PaymentsSettings> {
  return serializePaymentsSettings(await getSetting(env, "payments"));
}

/** Window from settings, with the env var as a fallback when settings are absent. */
export function paymentWindowMinutes(env: Env, settings: PaymentsSettings): number {
  if (settings.paymentWindowMinutes !== DEFAULT_PAYMENTS_SETTINGS.paymentWindowMinutes) {
    return settings.paymentWindowMinutes;
  }
  const envMinutes = Number(env.PAYMENT_WINDOW_MINUTES);
  if (Number.isInteger(envMinutes) && envMinutes >= 5 && envMinutes <= 1440) return envMinutes;
  return DEFAULT_PAYMENTS_SETTINGS.paymentWindowMinutes;
}
