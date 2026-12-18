/**
 * Razorpay client + signature verification (Phase 3 — Mentoring).
 *
 * Lazy, never throws at import time: getRazorpayClient() returns null
 * when RAZORPAY_KEY_ID / RAZORPAY_KEY_SECRET are unset, and callers
 * answer 503 / show an honest "payments not configured" state.
 *
 * Signature verification is HMAC-SHA256 server-side crypto — the
 * frontend is never trusted for payment state. createRazorpayOrder
 * always creates the order server-side from a server-side amount.
 */
import crypto from 'node:crypto';
import Razorpay from 'razorpay';
import { getEnv } from '../config/env';

export interface RazorpayOrder {
  id: string;
  amount: number;
  currency: string;
}

let cached: Razorpay | null | undefined;

export function getRazorpayClient(): Razorpay | null {
  if (cached !== undefined) return cached;
  const env = getEnv();
  if (!env.razorpayKeyId || !env.razorpayKeySecret) {
    cached = null;
    return null;
  }
  cached = new Razorpay({ key_id: env.razorpayKeyId, key_secret: env.razorpayKeySecret });
  return cached;
}

/** Test hook: reset the cached client (e.g. after stubbing process.env). */
export function resetRazorpayCache(): void {
  cached = undefined;
}

/** Test hook: install a client directly (tests use a fake). */
export function setRazorpayClientForTests(client: Razorpay | null): void {
  cached = client;
}

export async function createRazorpayOrder(args: {
  amountPaise: number;
  receipt: string;
}): Promise<RazorpayOrder> {
  const client = getRazorpayClient();
  if (!client) {
    throw new Error('Razorpay is not configured');
  }
  const order = await client.orders.create({
    amount: args.amountPaise,
    currency: 'INR',
    receipt: args.receipt,
  });
  // The SDK types amount as string | number; Razorpay amounts are paise integers.
  return { id: order.id, amount: Number(order.amount), currency: order.currency };
}

/**
 * Verify a Checkout success callback: HMAC-SHA256 of
 * `orderId|paymentId` with RAZORPAY_KEY_SECRET, compared in constant
 * time. Returns false (never throws) on any mismatch or missing secret.
 */
export function verifyRazorpaySignature(args: {
  orderId: string;
  paymentId: string;
  signature: string;
}): boolean {
  const env = getEnv();
  if (!env.razorpayKeySecret) return false;
  const expected = crypto
    .createHmac('sha256', env.razorpayKeySecret)
    .update(`${args.orderId}|${args.paymentId}`)
    .digest('hex');
  const sig = Buffer.from(args.signature, 'utf8');
  const exp = Buffer.from(expected, 'utf8');
  if (sig.length !== exp.length) return false;
  return crypto.timingSafeEqual(sig, exp);
}

/**
 * Verify a Razorpay webhook: HMAC-SHA256 of the RAW request body with
 * RAZORPAY_WEBHOOK_SECRET. The raw body is required — callers must pass
 * the unparsed buffer (see routes/payments.ts, express.raw). Returns
 * false (never throws) on any mismatch or missing secret.
 */
export function verifyWebhookSignature(rawBody: Buffer, signature: string): boolean {
  const env = getEnv();
  if (!env.razorpayWebhookSecret) return false;
  const expected = crypto.createHmac('sha256', env.razorpayWebhookSecret).update(rawBody).digest('hex');
  const sig = Buffer.from(signature, 'utf8');
  const exp = Buffer.from(expected, 'utf8');
  if (sig.length !== exp.length) return false;
  return crypto.timingSafeEqual(sig, exp);
}

/** Fetch a live payment from Razorpay (used by /verify to confirm capture). */
export async function fetchRazorpayPayment(paymentId: string): Promise<{
  id: string;
  order_id: string;
  amount: number;
  currency: string;
  status: string;
} | null> {
  const client = getRazorpayClient();
  if (!client) return null;
  try {
    const payment = await client.payments.fetch(paymentId);
    return {
      id: payment.id,
      order_id: payment.order_id,
      amount: Number(payment.amount),
      currency: payment.currency,
      status: payment.status,
    };
  } catch {
    return null;
  }
}

export interface RazorpayRefundResult {
  id: string;
  payment_id: string;
  amount: number;
  /** Razorpay refund state: 'pending' | 'processed' | 'failed'. */
  status: string;
}

/**
 * Initiate a real Razorpay refund for a captured payment
 * (client.payments.refund). Returns null when Razorpay is not
 * configured or the installed client has no refund method — callers
 * must then keep honest bookkeeping (refunds row stays 'pending' for
 * manual processing) and never claim money was returned. Throws on a
 * Razorpay API error so callers can record the failure honestly.
 * NOTE: initiating a refund is not settlement — status 'pending'
 * means Razorpay accepted it; the bank credit lands later.
 */
export async function refundRazorpayPayment(args: {
  paymentId: string;
  amountPaise: number;
  notes?: Record<string, string>;
}): Promise<RazorpayRefundResult | null> {
  const client = getRazorpayClient();
  if (!client) return null;
  const payments = client.payments as unknown as {
    refund?: (
      paymentId: string,
      params: { amount: number; notes?: Record<string, string> },
    ) => Promise<{ id: string; payment_id: string; amount: number | string; status: string }>;
  };
  if (typeof payments.refund !== 'function') return null;
  const refund = await payments.refund(args.paymentId, {
    amount: args.amountPaise,
    notes: args.notes,
  });
  return {
    id: refund.id,
    payment_id: refund.payment_id,
    amount: Number(refund.amount),
    status: refund.status,
  };
}
