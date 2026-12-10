# College360 — Frontend (Phase 1)

Vite + React + TypeScript + Tailwind CSS + React Router + TanStack Query +
React Hook Form + Zod + Lucide icons + Framer Motion.

## Setup

```bash
cp .env.example .env   # then fill in VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY
npm install
npm run dev            # http://localhost:5173
npm run build          # type-check + production build
```

The backend API base is `VITE_API_URL` (default `http://localhost:8080`).
See the shared contract at `../CONTRACT.md`.

## Structure

- `src/lib/` — `api.ts` (typed fetch client, all contract endpoints),
  `supabase.ts` (null-safe client), `types.ts` (contract types),
  `recentlyViewed.ts` / `compare.ts` (localStorage helpers).
- `src/context/AuthContext.tsx` — Supabase Auth (email/password, role in
  user metadata), exposes the JWT for protected API calls.
- `src/components/` — Header, Footer, CollegeCard, SearchBar, FilterPanel,
  DemoBadge, EmptyState, ErrorState, Pagination, LoadingSkeleton.
- `src/components/ui/` — shadcn-style button, input, card, badge, tabs, dialog.
- `src/pages/` — Home, Explore, CollegeDetail (11 tabs), Courses, CourseDetail,
  Compare, Exams, ExamDetail, Scholarships, ScholarshipDetail, About, Contact,
  Help, Privacy, Terms, Login, Register, Dashboard (protected), Saved.

## Hard rules (from the contract)

- Every button works or is not rendered. No dummy buttons, no dead forms.
- Demo numerics always carry the visible “Demo data — not verified” badge.
- No invented testimonials, reviews, placements or rankings — absent data
  shows an honest empty state.
- If the API is unreachable, pages show an honest error state, never fake data.
- Contact has no email backend in Phase 1: submitting opens the user’s own
  mail client (mailto) and the page says so plainly.
- System font stack only — no Google Fonts runtime dependency.
