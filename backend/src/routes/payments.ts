/**
 * Razorpay payments (Phase 3 — Mentoring).
 *   POST /api/payments/create-order — auth; creates a Razorpay order for
 *        a session booking. The amount ALWAYS comes from the booking's
 *        price_paise — never from the client. Free bookings (price 0)
 *        need no order (400). 503 when Razorpay is not configured.
 *   POST /api/payments/verify — auth; verifies a Checkout callback:
 *        HMAC check (400 on mismatch), then a LIVE Razorpay payment
 *        fetch requiring status 'captured' + matching order id + exact
 *        amount (402 otherwise). Idempotent: the same payment id on an
 *        already-paid order returns 200 immediately; a different payment
 *        id on a paid order is a 409. On success the payments row is
 *        marked paid (verified_at set) and the booking's payment_id is
 *        linked.
 *   POST /api/payments/webhook — no auth (Razorpay calls it); the route
 *        is protected by the webhook signature instead. Uses route-level
 *        express.raw({ type: 'application/json' }) so the raw body is
 *        available for HMAC verification — see the note below.
 *   GET  /api/payments/me — auth; own payments, newest first, paginated.
 *
 * Student Connect premium (018): payments with purpose
 * student_connect_consultation / student_connect_subscription are
 * created by routes/studentConnect.ts (purpose_id = consultation /
 * subscription id). Both verify and the webhook advance them through
 * the shared, idempotent confirmConsultation / activateSubscription
 * helpers, so whichever path lands first confirms the booking and the
 * other becomes a no-op. payment.failed never cancels a paid booking:
 * the consultation stays payment_pending and the student can retry
 * with a fresh order.
 *
 * Mounted at /api/payments (see app.ts). The webhook router is exported
 * separately (paymentsWebhookRouter) because it must be mounted BEFORE
 * the app-level express.json() middleware: once the body is parsed to
 * JSON the raw bytes are gone and the signature cannot be verified.
 * Mount it as:
 *   app.use('/api/payments/webhook', paymentsWebhookRouter);
 * placed BEFORE app.use(express.json(...)) in app.ts.
 * If it is mounted after express.json() the handler falls back to
 * re-serialising the parsed body (best effort — Razorpay sends compact
 * JSON, so this usually verifies, but it is not guaranteed).
 *
 * Strict rate limit (10 / 15 min) on create-order and verify.
 */
import crypto from 'node:crypto';
import express, { Router, type Request, type Response } from 'express';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { getSupabase } from '../lib/supabase';
import { requireAuth, type AuthedRequest } from '../lib/auth';
import {
  createRazorpayOrder,
  fetchRazorpayPayment,
  getRazorpayClient,
  verifyRazorpaySignature,
  verifyWebhookSignature,
} from '../lib/razorpay';
import { getEnv } from '../config/env';
import { activateSubscription, confirmConsultation } from '../lib/studentConnectPremium';
import {
  b,
  dbErrorStatus,
  paginatedResponse,
  paginationRange,
  paginationSchema,
  q,
  serviceUnavailable,
  uuidSchema,
  validateBody,
  validateQuery,
} from '../middleware/validate';

export const paymentsRouter = Router();
export const paymentsWebhookRouter = Router();

type Row = Record<string, unknown>;
type Sb = NonNullable<ReturnType<typeof getSupabase>>;

/** 10 requests / 15 min per IP on the payment-creation endpoints. */
function makePaymentLimiter() {
  return rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 10,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    handler: (_req: Request, res: Response) => {
      res.status(429).json({ error: 'Too many payment attempts, please try again later' });
    },
  });
}

// One limiter instance per route: a shared instance would count
// create-order + verify calls against the same 10-request budget.
const createOrderLimiter = makePaymentLimiter();
const verifyLimiter = makePaymentLimiter();

// ---------------------------------------------------------------------------
// POST /api/payments/create-order
// ---------------------------------------------------------------------------

const createOrderBodySchema = z.object({
  purpose: z.enum(['mentoring_session', 'application_fee', 'counselling']),
  purpose_id: uuidSchema,
});

type CreateOrderBody = z.infer<typeof createOrderBodySchema>;

paymentsRouter.post(
  '/create-order',
  requireAuth,
  createOrderLimiter,
  validateBody(createOrderBodySchema),
  async (req: AuthedRequest, res: Response) => {
    const sb = getSupabase();
    if (!sb) {
      serviceUnavailable(res);
      return;
    }
    const body = b<CreateOrderBody>(req);
    if (body.purpose !== 'mentoring_session') {
      res.status(400).json({ error: `Payments for purpose '${body.purpose}' are not supported yet` });
      return;
    }
    if (!getRazorpayClient()) {
      res.status(503).json({ error: 'Payments are not configured yet' });
      return;
    }
    try {
      const { data: booking, error: bookingError } = await sb
        .from('session_bookings')
        .select('*')
        .eq('id', body.purpose_id)
        .maybeSingle();
      if (bookingError) throw bookingError;
      const row = booking as Row | null;
      if (!row) {
        res.status(400).json({ error: 'Booking not found' });
        return;
      }
      if (row.student_id !== req.user!.id) {
        res.status(400).json({ error: 'This booking is not yours' });
        return;
      }
      const pricePaise = typeof row.price_paise === 'number' ? row.price_paise : 0;
      if (pricePaise <= 0) {
        res.status(400).json({ error: 'No payment required for this booking' });
        return;
      }
      // Already paid? Never create a second order for a paid booking.
      const { data: paid, error: paidError } = await sb
        .from('payments')
        .select('id')
        .eq('purpose_id', body.purpose_id)
        .eq('purpose', 'mentoring_session')
        .eq('status', 'paid')
        .limit(1);
      if (paidError) throw paidError;
      if (((paid ?? []) as Row[]).length > 0) {
        res.status(400).json({ error: 'This booking is already paid' });
        return;
      }
      const receipt = `px_${crypto.randomBytes(6).toString('hex')}`;
      const order = await createRazorpayOrder({ amountPaise: pricePaise, receipt });
      const { error: insertError } = await sb.from('payments').insert({
        user_id: req.user!.id,
        purpose: 'mentoring_session',
        purpose_id: body.purpose_id,
        razorpay_order_id: order.id,
        amount: order.amount,
        currency: order.currency,
        status: 'created',
      });
      if (insertError) throw insertError;
      const keyId = getEnv().razorpayKeyId ?? '';
      res.json({ order_id: order.id, amount: order.amount, currency: order.currency, key_id: keyId });
    } catch (err) {
      const e = err as { code?: string; message?: string };
      if (e.message === 'Razorpay is not configured') {
        res.status(503).json({ error: 'Payments are not configured yet' });
        return;
      }
      res.status(dbErrorStatus(e)).json({ error: 'Failed to create payment order' });
    }
  },
);

// ---------------------------------------------------------------------------
// POST /api/payments/verify
// ---------------------------------------------------------------------------

const verifyBodySchema = z.object({
  razorpay_order_id: z.string().trim().min(1),
  razorpay_payment_id: z.string().trim().min(1),
  razorpay_signature: z.string().trim().min(1),
});

type VerifyBody = z.infer<typeof verifyBodySchema>;

paymentsRouter.post(
  '/verify',
  requireAuth,
  verifyLimiter,
  validateBody(verifyBodySchema),
  async (req: AuthedRequest, res: Response) => {
    const sb = getSupabase();
    if (!sb) {
      serviceUnavailable(res);
      return;
    }
    const body = b<VerifyBody>(req);
    // 1. HMAC check — never trust the frontend's claim of payment.
    if (
      !verifyRazorpaySignature({
        orderId: body.razorpay_order_id,
        paymentId: body.razorpay_payment_id,
        signature: body.razorpay_signature,
      })
    ) {
      res.status(400).json({ error: 'Invalid payment signature' });
      return;
    }
    if (!getRazorpayClient()) {
      res.status(503).json({ error: 'Payments are not configured yet' });
      return;
    }
    try {
      const { data: payment, error: paymentError } = await sb
        .from('payments')
        .select('*')
        .eq('razorpay_order_id', body.razorpay_order_id)
        .maybeSingle();
      if (paymentError) throw paymentError;
      const row = payment as Row | null;
      if (!row) {
        res.status(404).json({ error: 'Payment order not found' });
        return;
      }
      if (row.user_id !== req.user!.id) {
        res.status(403).json({ error: 'This payment order is not yours' });
        return;
      }
      // 2. Idempotency: same payment id on a paid order → 200 at once;
      //    a different payment id on a paid order → 409.
      if (row.status === 'paid') {
        if (row.razorpay_payment_id === body.razorpay_payment_id) {
          // Self-heal a crash between marking paid and advancing the
          // Student Connect record (both helpers are idempotent).
          if (row.purpose === 'student_connect_consultation' && row.purpose_id) {
            await confirmConsultation(sb, row.purpose_id as string, {
              paymentId: row.id as string,
              actorId: req.user!.id,
              via: 'payments_verify_replay',
            });
          }
          if (row.purpose === 'student_connect_subscription' && row.purpose_id) {
            await activateSubscription(sb, row.purpose_id as string, {
              paymentId: row.id as string,
              actorId: req.user!.id,
              via: 'payments_verify_replay',
            });
          }
          res.json({ verified: true });
          return;
        }
        res.status(409).json({ error: 'This order is already paid with a different payment' });
        return;
      }
      // 3. Live check against Razorpay: captured + same order + exact amount.
      const live = await fetchRazorpayPayment(body.razorpay_payment_id);
      if (
        !live ||
        live.status !== 'captured' ||
        live.order_id !== body.razorpay_order_id ||
        live.amount !== (row.amount as number)
      ) {
        res.status(402).json({ error: 'Payment not captured or amount does not match' });
        return;
      }
      const { error: updateError } = await sb
        .from('payments')
        .update({
          status: 'paid',
          razorpay_payment_id: body.razorpay_payment_id,
          verified_at: new Date().toISOString(),
        })
        .eq('id', row.id as string);
      if (updateError) throw updateError;
      if (row.purpose === 'mentoring_session' && row.purpose_id) {
        const { error: bookingError } = await sb
          .from('session_bookings')
          .update({ payment_id: row.id })
          .eq('id', row.purpose_id as string);
        if (bookingError) throw bookingError;
      }
      if (row.purpose === 'student_connect_consultation' && row.purpose_id) {
        await confirmConsultation(sb, row.purpose_id as string, {
          paymentId: row.id as string,
          actorId: req.user!.id,
          via: 'payments_verify',
        });
      }
      if (row.purpose === 'student_connect_subscription' && row.purpose_id) {
        await activateSubscription(sb, row.purpose_id as string, {
          paymentId: row.id as string,
          actorId: req.user!.id,
          via: 'payments_verify',
        });
      }
      res.json({ verified: true });
    } catch (err) {
      const e = err as { code?: string };
      res.status(dbErrorStatus(e)).json({ error: 'Failed to verify payment' });
    }
  },
);

// ---------------------------------------------------------------------------
// GET /api/payments/me — own payments, newest first, paginated
// ---------------------------------------------------------------------------

const paymentsQuerySchema = z.object({ ...paginationSchema });

type PaymentsQuery = z.infer<typeof paymentsQuerySchema>;

paymentsRouter.get(
  '/me',
  requireAuth,
  validateQuery(paymentsQuerySchema),
  async (req: AuthedRequest, res: Response) => {
    const sb = getSupabase();
    if (!sb) {
      serviceUnavailable(res);
      return;
    }
    const query = q<PaymentsQuery>(req);
    try {
      const { from, to } = paginationRange(query.page, query.limit);
      const { data, error, count } = await sb
        .from('payments')
        .select('*', { count: 'exact' })
        .eq('user_id', req.user!.id)
        .order('created_at', { ascending: false })
        .range(from, to);
      if (error) throw error;
      res.json(paginatedResponse((data ?? []) as Row[], count ?? 0, query.page, query.limit));
    } catch (err) {
      const e = err as { code?: string };
      res.status(dbErrorStatus(e)).json({ error: 'Failed to fetch payments' });
    }
  },
);

// ---------------------------------------------------------------------------
// POST /api/payments/webhook — Razorpay webhook (signature-protected)
// ---------------------------------------------------------------------------

paymentsWebhookRouter.post(
  '/',
  express.raw({ type: 'application/json' }),
  async (req: Request, res: Response) => {
    const sb = getSupabase();
    if (!sb) {
      // Webhooks are server-to-server; a missing DB is a server problem.
      res.status(503).json({ error: 'Service not configured' });
      return;
    }
    const signature = req.headers['x-razorpay-signature'];
    // Raw body when this router runs before express.json(); otherwise the
    // already-parsed object, re-serialised (best effort — see header).
    const rawBody: Buffer = Buffer.isBuffer(req.body)
      ? req.body
      : Buffer.from(JSON.stringify(req.body ?? {}), 'utf8');
    if (typeof signature !== 'string' || !verifyWebhookSignature(rawBody, signature)) {
      res.status(400).json({ error: 'Invalid webhook signature' });
      return;
    }
    let payload: Record<string, unknown>;
    try {
      payload = Buffer.isBuffer(req.body)
        ? (JSON.parse(rawBody.toString('utf8')) as Record<string, unknown>)
        : (req.body as Record<string, unknown>);
    } catch {
      res.status(400).json({ error: 'Invalid webhook payload' });
      return;
    }
    try {
      const event = payload.event as string | undefined;
      const entity = (
        (payload.payload as Record<string, unknown> | undefined)?.payment as
          | Record<string, unknown>
          | undefined
      )?.entity as Record<string, unknown> | undefined;
      if (event === 'payment.captured' || event === 'payment.failed') {
        const orderId = entity?.order_id as string | undefined;
        const paymentId = entity?.id as string | undefined;
        if (orderId) {
          const { data: payment, error: paymentError } = await sb
            .from('payments')
            .select('*')
            .eq('razorpay_order_id', orderId)
            .maybeSingle();
          if (paymentError) throw paymentError;
          const row = payment as Row | null;
          if (row && event === 'payment.captured') {
            // Amount guard: a captured amount that does not match the
            // server-created order never advances anything (still 200
            // so Razorpay stops retrying; the mismatch is logged).
            const entityAmount =
              entity?.amount === undefined || entity?.amount === null ? null : Number(entity.amount);
            if (entityAmount !== null && entityAmount !== (row.amount as number)) {
              // eslint-disable-next-line no-console
              console.error('Razorpay webhook amount mismatch; not advancing payment', {
                orderId,
                expected: row.amount,
                received: entityAmount,
              });
            } else {
              if (row.status !== 'paid') {
                const { error: updateError } = await sb
                  .from('payments')
                  .update({
                    status: 'paid',
                    razorpay_payment_id: paymentId ?? row.razorpay_payment_id,
                    verified_at: new Date().toISOString(),
                  })
                  .eq('id', row.id as string);
                if (updateError) throw updateError;
              }
              // Advance the paid-for record even on a replayed webhook:
              // every branch below is idempotent, so a crash between
              // marking paid and advancing self-heals on retry.
              if (row.purpose === 'mentoring_session' && row.purpose_id) {
                const { error: bookingError } = await sb
                  .from('session_bookings')
                  .update({ payment_id: row.id })
                  .eq('id', row.purpose_id as string);
                if (bookingError) throw bookingError;
              }
              if (row.purpose === 'student_connect_consultation' && row.purpose_id) {
                await confirmConsultation(sb, row.purpose_id as string, {
                  paymentId: row.id as string,
                  via: 'webhook',
                });
              }
              if (row.purpose === 'student_connect_subscription' && row.purpose_id) {
                await activateSubscription(sb, row.purpose_id as string, {
                  paymentId: row.id as string,
                  via: 'webhook',
                });
              }
            }
          } else if (row && event === 'payment.failed' && row.status !== 'paid') {
            // Never cancels a paid booking; Student Connect
            // consultations stay payment_pending for a fresh order.
            const { error: updateError } = await sb
              .from('payments')
              .update({ status: 'failed', razorpay_payment_id: paymentId ?? row.razorpay_payment_id })
              .eq('id', row.id as string);
            if (updateError) throw updateError;
          }
        }
      }
      // Always 200 on a valid signature — Razorpay retries otherwise.
      res.json({ ok: true });
    } catch (err) {
      const e = err as { code?: string };
      res.status(dbErrorStatus(e)).json({ error: 'Failed to process webhook' });
    }
  },
);
