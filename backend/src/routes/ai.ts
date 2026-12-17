/**
 * Phase 6 — AI assistant (brief §21). Mounted later at /api/ai.
 *
 * GET  /api/ai/status — { configured: boolean }, no auth. True only when
 * GROQ_API_KEY is set.
 * POST /api/ai/chat — auth required. Grounds the answer in live platform
 * data (colleges, courses/fees, placements, exams, scholarships, and
 * cutoffs when that table exists) and calls Groq with plain fetch.
 *
 * Grounding rules: the model is instructed to answer ONLY from the data
 * supplied in the prompt, to say explicitly when data is unavailable, and
 * never to invent rankings, placements, fees, dates or cutoffs. Demo/sample
 * rows are labelled as such in the grounding text and must never be
 * presented as verified. No mock AI responses in production code; the Groq
 * key is never logged or returned.
 *
 * The `cutoffs` table is created by Phase 4 (007_admissions.sql) and does
 * not exist yet in this workspace — the retrieval queries it defensively
 * and skips it when the query errors or returns no rows.
 */
import { Router, type Response } from 'express';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { getSupabase } from '../lib/supabase';
import { requireAuth, type AuthedRequest } from '../lib/auth';
import { b, dbErrorStatus, serviceUnavailable, validateBody } from '../middleware/validate';

export const aiRouter = Router();

export const GROQ_MODEL = 'openai/gpt-oss-120b';
const GROQ_API_URL = 'https://api.groq.com/openai/v1/chat/completions';
const GROQ_TIMEOUT_MS = 30_000;
const AI_NOT_CONFIGURED = 'AI is not configured yet. Set GROQ_API_KEY to enable the assistant.';
const AI_UNAVAILABLE = 'AI service is unavailable right now, please try again';

/**
 * System prompt — the no-invention / grounded-only rules live here so the
 * model can never answer from its own (possibly stale) knowledge of Indian
 * colleges. Tests assert on these exact phrases.
 */
export const SYSTEM_PROMPT = [
  'You are College360\'s AI assistant, helping students and parents with Indian college admissions.',
  'You answer in the user\'s language — English, Hindi, or Hinglish — matching how they asked.',
  'GROUNDING RULES — follow these strictly:',
  '- Answer ONLY using the verified platform data provided in this prompt. Do not use any other knowledge about colleges, exams, fees, or cutoffs.',
  '- If the requested information is not in the provided data, say so explicitly (e.g. "I don\'t have verified data for that yet") and suggest where the user can check — never guess.',
  '- Never invent rankings, NIRF ranks, placement percentages, salary packages, fees, exam dates, or cutoffs.',
  '- Never present demo/sample data as verified. Rows marked "(demo/sample data — NOT verified)" are samples only: if you mention them, label them as demo data.',
  '- Keep answers short and practical. Use Indian English and rupee amounts as given in the data.',
  '- Always end your reply with a short "Sources" list naming the platform rows you used (college, course, scholarship, exam, or placement names). If no data was available, say "Sources: none — no matching platform data".',
].join('\n');

export type AiSourceType = 'college' | 'course' | 'scholarship' | 'exam' | 'cutoff' | 'placement';

export interface AiSource {
  type: AiSourceType;
  id: string;
  name: string;
}

type Row = Record<string, unknown>;
type Sb = NonNullable<ReturnType<typeof getSupabase>>;

function getGroqKey(): string | undefined {
  return process.env.GROQ_API_KEY || undefined;
}

/** Small words that carry no retrieval signal. */
const STOPWORDS = new Set([
  'which', 'what', 'where', 'when', 'how', 'about', 'under', 'find', 'tell',
  'show', 'list', 'give', 'please', 'explain', 'there', 'that', 'this',
  'have', 'has', 'are', 'the', 'and', 'with', 'from', 'into', 'per', 'year',
  'years', 'can', 'should', 'much', 'many', 'does', 'offer', 'offers',
  'for', 'of', 'to', 'a', 'an', 'my', 'i', 'me', 'want', 'need', 'get',
  'know', 'like', 'best', 'good', 'top', 'india', 'indian',
]);

/** Lowercase alphanumeric keywords (>= 3 chars), stopwords removed, max 6. */
function keywords(message: string): string[] {
  const words = message
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !STOPWORDS.has(w));
  return [...new Set(words)].slice(0, 6);
}

function sanitizeKeyword(word: string): string {
  return word.replace(/[^a-z0-9]/g, '');
}

/**
 * Mandatory approval workflow: only status='published' colleges are
 * public. A NULL/missing status is a pre-013 row/fixture and is treated
 * as published, matching colleges.ts / compare.ts. Unpublished colleges
 * (draft/pending_review/info_requested/rejected/suspended/archived)
 * must never ground an AI answer or appear in its citations.
 */
const PUBLISHED_OR_NULL = 'status.eq.published,status.is.null';
const isPublishedCollege = (row: Row): boolean => !row.status || row.status === 'published';

function demoLabel(row: Row): string {
  return row.verification_status === 'demo' ? ' (demo/sample data — NOT verified)' : '';
}

function inr(value: unknown): string {
  return typeof value === 'number' ? `₹${value.toLocaleString('en-IN')}` : 'not listed';
}

/**
 * Keyword retrieval over the existing tables. Returns grounding text for
 * the system prompt plus the typed sources the reply cites. Total sources
 * are capped at ~10 (a shared budget across categories).
 */
async function retrieveGrounding(sb: Sb, message: string): Promise<{ text: string; sources: AiSource[] }> {
  const lower = message.toLowerCase();
  const kws = keywords(message).map(sanitizeKeyword).filter(Boolean);
  const sections: string[] = [];
  const sources: AiSource[] = [];
  let budget = 10;
  const take = (want: number): number => {
    const n = Math.min(want, budget);
    budget -= n;
    return n;
  };

  const dedupeById = <T extends Row>(rows: T[]): T[] => {
    const seen = new Set<string>();
    return rows.filter((r) => {
      const id = String(r.id ?? '');
      if (!id || seen.has(id)) return false;
      seen.add(id);
      return true;
    });
  };

  // --- Colleges: keyword match on name / city / state. ---
  let colleges: Row[] = [];
  for (const kw of kws) {
    if (colleges.length >= 3) break;
    const { data, error } = await sb
      .from('colleges')
      .select('*')
      .or(PUBLISHED_OR_NULL)
      .or(`name.ilike.%${kw}%,city.ilike.%${kw}%,state.ilike.%${kw}%`)
      .limit(10);
    if (!error && data) colleges.push(...(data as Row[]));
  }
  colleges = dedupeById(colleges).slice(0, take(3));
  const collegeIds = colleges.map((c) => String(c.id));
  const collegeName = new Map(colleges.map((c) => [String(c.id), String(c.name ?? 'Unknown college')] as const));

  if (colleges.length > 0) {
    sections.push(
      'Colleges:\n' +
        colleges
          .map(
            (c) =>
              `- ${c.name} — ${c.city ?? '?'}, ${c.state ?? '?'} | Type: ${c.type ?? 'not listed'} | NIRF rank: ${
                typeof c.nirf_rank === 'number' ? String(c.nirf_rank) : 'not listed'
              } | NAAC: ${c.naac_grade ?? 'not listed'} | Status: ${c.verification_status ?? 'pending_verification'}${demoLabel(c)}`,
          )
          .join('\n'),
    );
    for (const c of colleges) {
      sources.push({ type: 'college', id: String(c.id), name: String(c.name ?? 'Unknown college') });
    }
  }

  // --- Courses: keyword match on name / category. ---
  let courses: Row[] = [];
  for (const kw of kws) {
    if (courses.length >= 3) break;
    const { data, error } = await sb
      .from('courses')
      .select('*')
      .or(`name.ilike.%${kw}%,category.ilike.%${kw}%`)
      .limit(10);
    if (!error && data) courses.push(...(data as Row[]));
  }
  // Intent fallback: a course question with no keyword hit still lists courses.
  if (courses.length === 0 && /course|b\.?tech|mbbs|bba|b\.?com|degree|b\.?sc|llb|b\.?pharm|b\.?arch/i.test(message)) {
    const { data, error } = await sb.from('courses').select('*').order('name', { ascending: true }).limit(3);
    if (!error && data) courses.push(...(data as Row[]));
  }
  courses = dedupeById(courses).slice(0, take(2));
  const courseIds = courses.map((c) => String(c.id));
  const courseName = new Map(courses.map((c) => [String(c.id), String(c.name ?? 'Unknown course')] as const));

  // --- College courses + fees for the matched colleges (or courses). ---
  let collegeCourses: Row[] = [];
  if (collegeIds.length > 0) {
    const { data, error } = await sb.from('college_courses').select('*').in('college_id', collegeIds).limit(6);
    if (!error && data) collegeCourses.push(...(data as Row[]));
  } else if (courseIds.length > 0) {
    const { data, error } = await sb.from('college_courses').select('*').in('course_id', courseIds).limit(6);
    if (!error && data) collegeCourses.push(...(data as Row[]));
  } else if (/budget|fee|cost|afford|cheap/i.test(message)) {
    // No college/course matched but the user asked about money: cheapest
    // college-course links, fees first (null fees sort last; drop them).
    const { data, error } = await sb
      .from('college_courses')
      .select('*')
      .order('fees_annual', { ascending: true })
      .limit(8);
    if (!error && data) {
      collegeCourses.push(...((data as Row[]).filter((r) => typeof r.fees_annual === 'number')));
    }
  }
  collegeCourses = dedupeById(collegeCourses);
  if (collegeCourses.length > 0) {
    // Resolve names for any college/course not already matched above.
    // The course_id / cheapest-fees branches above can pull rows for
    // colleges that were not keyword-matched, so this lookup is
    // published-only and rows whose college does not resolve to a
    // published college are dropped before fees/citations are built.
    const extraCollegeIds = [
      ...new Set(collegeCourses.map((r) => String(r.college_id)).filter((id) => !collegeName.has(id))),
    ];
    if (extraCollegeIds.length > 0) {
      const { data } = await sb
        .from('colleges')
        .select('*')
        .in('id', extraCollegeIds)
        .or(PUBLISHED_OR_NULL);
      for (const c of (data ?? []) as Row[]) {
        if (isPublishedCollege(c)) collegeName.set(String(c.id), String(c.name ?? 'Unknown college'));
      }
    }
    collegeCourses = collegeCourses
      .filter((r) => collegeName.has(String(r.college_id)))
      .slice(0, take(4));
  }
  if (collegeCourses.length > 0) {
    const extraCourseIds = collegeCourses.map((r) => String(r.course_id)).filter((id) => !courseName.has(id));
    if (extraCourseIds.length > 0) {
      const { data } = await sb.from('courses').select('*').in('id', extraCourseIds);
      for (const c of (data ?? []) as Row[]) courseName.set(String(c.id), String(c.name ?? 'Unknown course'));
    }
    // Prefer course_fees.tuition_annual when college_courses.fees_annual is null.
    const feeByKey = new Map<string, number>();
    const feeCollegeIds = [...new Set(collegeCourses.map((r) => String(r.college_id)))];
    if (feeCollegeIds.length > 0) {
      const { data } = await sb.from('course_fees').select('*').in('college_id', feeCollegeIds);
      for (const f of (data ?? []) as Row[]) {
        if (typeof f.tuition_annual === 'number') {
          feeByKey.set(`${String(f.college_id)}|${String(f.course_id)}`, f.tuition_annual as number);
        }
      }
    }
    const feeLines = collegeCourses.map((r) => {
      const fee =
        typeof r.fees_annual === 'number'
          ? (r.fees_annual as number)
          : feeByKey.get(`${String(r.college_id)}|${String(r.course_id)}`);
      return `- ${collegeName.get(String(r.college_id)) ?? 'Unknown college'} — ${courseName.get(String(r.course_id)) ?? 'Unknown course'}: ${
        fee !== undefined ? `${inr(fee)} per year` : 'fees not listed'
      }${demoLabel(r)}`;
    });
    sections.push('Courses & fees:\n' + feeLines.join('\n'));
    for (const r of collegeCourses) {
      sources.push({
        type: 'course',
        id: String(r.id),
        name: `${collegeName.get(String(r.college_id)) ?? 'Unknown college'} — ${courseName.get(String(r.course_id)) ?? 'Unknown course'}`,
      });
    }
  }

  // --- Placement reports for the matched colleges (verified vs demo). ---
  if (collegeIds.length > 0) {
    const { data, error } = await sb.from('placement_reports').select('*').in('college_id', collegeIds).limit(4);
    const placements = !error && data ? dedupeById(data as Row[]).slice(0, take(2)) : [];
    if (placements.length > 0) {
      sections.push(
        'Placements:\n' +
          placements
            .map(
              (p) =>
                `- ${collegeName.get(String(p.college_id)) ?? 'Unknown college'} (${p.academic_year ?? 'year not listed'}): ${
                  typeof p.placement_percentage === 'number' ? `${p.placement_percentage}% placed` : 'placement % not listed'
                }, highest ${inr(p.highest_package_lpa)} LPA, average ${inr(p.average_package_lpa)} LPA | Status: ${
                  p.verification_status ?? 'pending_verification'
                }${demoLabel(p)}`,
            )
            .join('\n'),
      );
      for (const p of placements) {
        sources.push({
          type: 'placement',
          id: String(p.id),
          name: `${collegeName.get(String(p.college_id)) ?? 'Unknown college'} placements (${p.academic_year ?? ''})`.trim(),
        });
      }
    }
  }

  // --- Entrance exams: keyword match, plus intent fallback. ---
  let exams: Row[] = [];
  for (const kw of kws) {
    if (exams.length >= 3) break;
    const { data, error } = await sb
      .from('entrance_exams')
      .select('*')
      .or(`name.ilike.%${kw}%,conducting_body.ilike.%${kw}%`)
      .limit(10);
    if (!error && data) exams.push(...(data as Row[]));
  }
  if (exams.length === 0 && /exam|jee|neet|cuet|clat|entrance|admission test/i.test(message)) {
    const { data, error } = await sb.from('entrance_exams').select('*').order('name', { ascending: true }).limit(3);
    if (!error && data) exams.push(...(data as Row[]));
  }
  exams = dedupeById(exams).slice(0, take(2));
  if (exams.length > 0) {
    const examIds = exams.map((e) => String(e.id));
    const datesByExam = new Map<string, Row[]>();
    const { data: datesData } = await sb.from('exam_dates').select('*').in('exam_id', examIds);
    for (const d of (datesData ?? []) as Row[]) {
      const list = datesByExam.get(String(d.exam_id)) ?? [];
      list.push(d);
      datesByExam.set(String(d.exam_id), list);
    }
    sections.push(
      'Entrance exams:\n' +
        exams
          .map((e) => {
            const dates = (datesByExam.get(String(e.id)) ?? [])
              .map((d) => `${d.event_name ?? 'Event'}: ${d.event_date ?? 'date not listed'}`)
              .join('; ');
            return `- ${e.name} (${e.conducting_body ?? 'body not listed'})${dates ? ` — ${dates}` : ''}${demoLabel(e)}`;
          })
          .join('\n'),
    );
    for (const e of exams) {
      sources.push({ type: 'exam', id: String(e.id), name: String(e.name ?? 'Unknown exam') });
    }
  }

  // --- Scholarships: keyword match, plus intent fallback. ---
  let scholarships: Row[] = [];
  for (const kw of kws) {
    if (scholarships.length >= 3) break;
    const { data, error } = await sb
      .from('scholarships')
      .select('*')
      .or(`name.ilike.%${kw}%,provider.ilike.%${kw}%,eligibility.ilike.%${kw}%`)
      .limit(10);
    if (!error && data) scholarships.push(...(data as Row[]));
  }
  if (scholarships.length === 0 && /scholarship/i.test(message)) {
    const { data, error } = await sb.from('scholarships').select('*').order('name', { ascending: true }).limit(3);
    if (!error && data) scholarships.push(...(data as Row[]));
  }
  scholarships = dedupeById(scholarships).slice(0, take(2));
  if (scholarships.length > 0) {
    sections.push(
      'Scholarships:\n' +
        scholarships
          .map(
            (s) =>
              `- ${s.name} (provider: ${s.provider ?? 'not listed'}) — eligibility: ${s.eligibility ?? 'not listed'}; deadline: ${
                s.deadline ?? 'not listed'
              }${s.official_link ? `; ${s.official_link}` : ''}${demoLabel(s)}`,
          )
          .join('\n'),
    );
    for (const s of scholarships) {
      sources.push({ type: 'scholarship', id: String(s.id), name: String(s.name ?? 'Unknown scholarship') });
    }
  }

  // --- Cutoffs: defensive — the table is created by Phase 4 and may not
  // exist yet. Any error (or no rows) means "no cutoff data", never a crash.
  if (budget > 0) {
    try {
      const { data, error } = await sb.from('cutoffs').select('*').limit(10);
      if (!error && data && (data as Row[]).length > 0) {
        // Cutoff rows carry a college_id: only ground answers in cutoffs
        // for published colleges (NULL status = published, as above).
        const cutoffCollegeIds = [
          ...new Set((data as Row[]).map((r) => String(r.college_id ?? '')).filter(Boolean)),
        ];
        const publishedIds = new Set<string>();
        if (cutoffCollegeIds.length > 0) {
          const { data: cutoffColleges } = await sb
            .from('colleges')
            .select('id, status')
            .in('id', cutoffCollegeIds)
            .or(PUBLISHED_OR_NULL);
          for (const c of (cutoffColleges ?? []) as Row[]) {
            if (isPublishedCollege(c)) publishedIds.add(String(c.id));
          }
        }
        const rows = (data as Row[])
          .filter((r) => publishedIds.has(String(r.college_id ?? '')))
          .slice(0, take(2));
        if (rows.length > 0) {
          sections.push(
            'Cutoffs:\n' +
              rows.map((r) => `- ${JSON.stringify(r)}${demoLabel(r)}`).join('\n'),
          );
          for (const r of rows) {
            sources.push({
              type: 'cutoff',
              id: String(r.id ?? ''),
              name: String(r.college_name ?? r.course_name ?? r.exam_name ?? 'Cutoff'),
            });
          }
        }
      }
    } catch {
      // Table does not exist yet (pre-Phase 4) — skip cutoffs silently.
    }
  }

  const text =
    sections.length > 0
      ? '[Platform data — use ONLY this data to answer.]\n' + sections.join('\n\n')
      : '[Platform data — no matching rows were found in the College360 database for this question. Say explicitly that the information is not available.]';
  return { text, sources: sources.slice(0, 10) };
}

// 20 requests / minute per IP on this router (on top of the app-wide limiter).
aiRouter.use(
  rateLimit({
    windowMs: 60 * 1000,
    limit: 20,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    handler: (_req, res: Response) => {
      res.status(429).json({ error: 'Too many requests, please try again later' });
    },
  }),
);

aiRouter.get('/status', (_req, res: Response) => {
  res.json({ configured: Boolean(getGroqKey()) });
});

const chatBodySchema = z.object({
  message: z.string().trim().min(1).max(2000),
  history: z
    .array(z.object({ role: z.enum(['user', 'assistant']), content: z.string().min(1).max(2000) }))
    .max(10)
    .optional(),
});

type ChatBody = z.infer<typeof chatBodySchema>;

aiRouter.post('/chat', validateBody(chatBodySchema), requireAuth, async (req: AuthedRequest, res: Response) => {
  const groqKey = getGroqKey();
  if (!groqKey) {
    res.status(503).json({ error: AI_NOT_CONFIGURED });
    return;
  }
  const sb = getSupabase();
  if (!sb) {
    serviceUnavailable(res);
    return;
  }
  const { message, history } = b<ChatBody>(req);
  try {
    const { text: grounding, sources } = await retrieveGrounding(sb, message);

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), GROQ_TIMEOUT_MS);
    let groqRes: globalThis.Response;
    try {
      groqRes = await fetch(GROQ_API_URL, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${groqKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model: GROQ_MODEL,
          temperature: 0.2,
          max_tokens: 1200,
          messages: [
            { role: 'system', content: `${SYSTEM_PROMPT}\n\n${grounding}` },
            ...(history ?? []).map((h) => ({ role: h.role, content: h.content })),
            { role: 'user', content: message },
          ],
        }),
        signal: controller.signal,
      });
    } catch {
      clearTimeout(timer);
      res.status(502).json({ error: AI_UNAVAILABLE });
      return;
    }
    clearTimeout(timer);

    // Never leak the provider error body — a generic 502 either way.
    if (!groqRes.ok) {
      res.status(502).json({ error: AI_UNAVAILABLE });
      return;
    }
    const data: unknown = await groqRes.json().catch(() => null);
    const reply = (data as { choices?: Array<{ message?: { content?: unknown } }> } | null)?.choices?.[0]?.message
      ?.content;
    if (typeof reply !== 'string' || !reply.trim()) {
      res.status(502).json({ error: AI_UNAVAILABLE });
      return;
    }
    res.json({ reply: reply.trim(), sources });
  } catch (err) {
    const e = err as { code?: string };
    res.status(dbErrorStatus(e)).json({ error: 'Failed to get an AI response' });
  }
});
