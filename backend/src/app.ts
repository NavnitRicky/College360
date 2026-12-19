/**
 * Express app factory (no listening here, so tests can boot it in-process).
 * Security: helmet, CORS allowlist, JSON body parsing, rate limiting on /api/.
 * The error handler never leaks internals in production.
 */
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import cors from 'cors';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import { getEnv } from './config/env';
import { healthRouter } from './routes/health';
import { collegesRouter } from './routes/colleges';
import { coursesRouter } from './routes/courses';
import { examsRouter } from './routes/exams';
import { scholarshipsRouter } from './routes/scholarships';
import { compareRouter } from './routes/compare';
import { savedRouter } from './routes/saved';
import { comparisonsRouter } from './routes/comparisons';
import { studentsRouter } from './routes/students';
import { profileRouter } from './routes/profile';
import { verificationRouter } from './routes/verification';
import { connectionsRouter } from './routes/connections';
import { conversationsRouter } from './routes/conversations';
import { postsRouter, reportsRouter } from './routes/posts';
import { reviewsRouter } from './routes/reviews';
import { mentorsRouter } from './routes/mentors';
import { sessionsRouter } from './routes/sessions';
import { paymentsRouter, paymentsWebhookRouter } from './routes/payments';
import { applicationsRouter } from './routes/applications';
import { counsellingRouter } from './routes/counselling';
import { cutoffsRouter } from './routes/cutoffs';
import { collegeAdminRouter } from './routes/collegeAdmin';
import { superAdminRouter } from './routes/superAdmin';
import { aiRouter } from './routes/ai';
// Audit + Redesign.
import { notificationsRouter } from './routes/notifications';
import { followsRouter } from './routes/follows';
import { eventsRouter } from './routes/events';
import { roommatesRouter } from './routes/roommates';
// Discovery/Profile module — college profile admin, drafts, dataset import.
import { discoveryAdminRouter } from './routes/discoveryAdmin';
// Mandatory college approval (016) — owner submissions + ownership claims;
// the super-admin review queue lives in superAdminRouter (/api/admin).
import { collegeClaimsRouter, collegeSubmissionsRouter } from './routes/collegeSubmissions';
// Verified Student Connect (017, Stage A) — mentor verification,
// college-wise mentor search, free-connect requests, admin pricing.
import { studentConnectRouter } from './routes/studentConnect';

export function createApp(): Express {
  const env = getEnv();
  const app = express();

  // Render and Vercel each sit one proxy in front of the app. Without this,
  // req.ip is the proxy's address for every visitor, so the per-IP rate
  // limiters below (and the AI/payment limiters) become one shared bucket
  // for the whole site: 100 API calls from anyone blocks everyone.
  app.set('trust proxy', 1);

  app.use(helmet());
  app.use(
    cors({
      origin: env.allowedOrigins,
      credentials: true,
    }),
  );
  // Phase 3 — Razorpay webhook needs the raw body for HMAC verification, so
  // it is mounted BEFORE express.json() (the webhook router parses raw itself).
  app.use('/api/payments/webhook', paymentsWebhookRouter);
  // 2mb: dataset import rows (<=1000) and multi-step draft form_data are
  // larger than ordinary payloads; everything else stays small in practice.
  app.use(express.json({ limit: '2mb' }));

  // 100 requests / 15 min per IP on all API routes. Health checks are
  // exempt so platform/monitoring probes never consume a visitor's budget
  // or report the service down while it is up.
  app.use(
    '/api/',
    rateLimit({
      windowMs: 15 * 60 * 1000,
      limit: 100,
      skip: (req: Request) => req.path === '/health',
      standardHeaders: 'draft-7',
      legacyHeaders: false,
      handler: (_req: Request, res: Response) => {
        res.status(429).json({ error: 'Too many requests, please try again later' });
      },
    }),
  );

  app.use('/api/health', healthRouter);
  app.use('/api/colleges', collegesRouter);
  app.use('/api/courses', coursesRouter);
  app.use('/api/exams', examsRouter);
  app.use('/api/scholarships', scholarshipsRouter);
  app.use('/api/compare', compareRouter);
  app.use('/api/saved', savedRouter);
  app.use('/api/comparisons', comparisonsRouter);
  // Phase 2 — student networking.
  app.use('/api/students', studentsRouter);
  app.use('/api/profile', profileRouter);
  app.use('/api/verification', verificationRouter);
  app.use('/api/connections', connectionsRouter);
  app.use('/api/conversations', conversationsRouter);
  app.use('/api/posts', postsRouter);
  // POST /api/reports lives in routes/posts.ts (reportsRouter) — the feed's
  // moderation surface — mounted here so the URL stays RESTful.
  app.use('/api/reports', reportsRouter);
  // Reviews router is mounted at /api and defines its full paths
  // (/colleges/:slug/reviews, /reviews/:id/...) itself.
  app.use('/api', reviewsRouter);
  // Phase 3 — Mentoring + payments.
  app.use('/api/mentors', mentorsRouter);
  app.use('/api/sessions', sessionsRouter);
  app.use('/api/payments', paymentsRouter);
  // Phase 4 — Admissions. Routers define their full paths
  // (/applications, /admission-info, /counselling, /cutoffs) themselves.
  app.use('/api', applicationsRouter);
  app.use('/api', counsellingRouter);
  app.use('/api', cutoffsRouter);
  // Phase 5 — Admin dashboards.
  app.use('/api/college-admin', collegeAdminRouter);
  app.use('/api/admin', superAdminRouter);
  // Phase 6 — AI assistant.
  app.use('/api/ai', aiRouter);
  // Audit + Redesign — notifications, follows (mounted alongside the
  // student directory), public events, roommate discovery.
  app.use('/api/notifications', notificationsRouter);
  app.use('/api/students', followsRouter);
  app.use('/api/events', eventsRouter);
  app.use('/api/roommates', roommatesRouter);
  // Discovery/Profile — super-admin / college-admin profile management.
  app.use('/api/discovery-admin', discoveryAdminRouter);
  // Mandatory college approval — owner submissions + claims (auth required;
  // nothing submitted here is public until super-admin approval).
  app.use('/api/college-submissions', collegeSubmissionsRouter);
  app.use('/api/college-claims', collegeClaimsRouter);
  // Verified Student Connect — public mentor search + auth mentor/
  // free-request routes + super-admin verification/pricing under
  // /api/student-connect/admin/*.
  app.use('/api/student-connect', studentConnectRouter);

  app.use((_req: Request, res: Response) => {
    res.status(404).json({ error: 'Not found' });
  });

  // Central error handler: never leak stack traces / internals in production.
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  app.use((err: Error, _req: Request, res: Response, _next: NextFunction) => {
    if (env.nodeEnv !== 'production') {
      // eslint-disable-next-line no-console
      console.error(err);
    }
    res.status(500).json({ error: env.nodeEnv === 'production' ? 'Internal server error' : err.message });
  });

  return app;
}

// Vercel Express entry point: the platform expects a default export that is
// the Express application (function/server). createApp() stays available for
// tests and local bootstrapping.
const app = createApp();

export default app;
