/**
 * Zod validation helpers + shared error responses.
 * All list endpoints validate query params with Zod and answer
 * 400 { error } on failure. Nothing here ever logs secrets.
 */
import type { NextFunction, Request, Response } from 'express';
import { z } from 'zod';

export function serviceUnavailable(res: Response): void {
  res.status(503).json({ error: 'Service not configured' });
}

/** Map a Supabase/PostgREST error to an HTTP status (400 for bad input). */
export function dbErrorStatus(error: { code?: string; message?: string } | null | undefined): number {
  if (!error) return 500;
  // Server-side visibility: the API response stays generic, but the real
  // database error must be visible in the backend terminal for diagnosis.
  console.error(`[db] ${error.code ?? 'no-code'}: ${error.message ?? 'unknown database error'}`);
  // 22P02 invalid uuid / 22P03 / 23502 not-null / 23505 unique handled by callers
  if (error.code === '22P02' || error.code === '22P03' || error.code === '42703') return 400;
  return 500;
}

export function validateQuery<T>(schema: z.ZodType<T, z.ZodTypeDef, unknown>) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const result = schema.safeParse(req.query);
    if (!result.success) {
      const first = result.error.issues[0];
      res.status(400).json({ error: first ? `${first.path.join('.')}: ${first.message}` : 'Invalid query parameters' });
      return;
    }
    // Attach the parsed (coerced) values for the handler to use.
    (req as Request & { validatedQuery: T }).validatedQuery = result.data;
    next();
  };
}

export function validateBody<T>(schema: z.ZodType<T, z.ZodTypeDef, unknown>) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const result = schema.safeParse(req.body);
    if (!result.success) {
      const first = result.error.issues[0];
      res.status(400).json({ error: first ? `${first.path.join('.')}: ${first.message}` : 'Invalid request body' });
      return;
    }
    (req as Request & { validatedBody: T }).validatedBody = result.data;
    next();
  };
}

/** Shared query-param building blocks. */
export const paginationSchema = {
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
};

export const uuidSchema = z.string().uuid();

/** http(s) URL — z.string().url() alone also accepts other schemes. */
export const httpUrlSchema = z
  .string()
  .url()
  .refine((v) => v.startsWith('http://') || v.startsWith('https://'), 'URL must use http(s)');

export function paginationRange(page: number, limit: number): { from: number; to: number } {
  const from = (page - 1) * limit;
  return { from, to: from + limit - 1 };
}

export function paginatedResponse<T>(data: T[], total: number, page: number, limit: number) {
  return { data, total, page, totalPages: Math.max(1, Math.ceil(total / limit)) };
}

/** Read validated query/body attached by the middleware above. */
export function q<T>(req: Request): T {
  return (req as Request & { validatedQuery: T }).validatedQuery;
}
export function b<T>(req: Request): T {
  return (req as Request & { validatedBody: T }).validatedBody;
}
