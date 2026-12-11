# College360 — Supabase Database

Database schema, Row Level Security policies, and demo seed data for the
College360 college discovery / admission platform. The exact table and column
names are defined in `../CONTRACT.md` — backend and frontend builders use the
same contract.

## Files

| File | Purpose |
| --- | --- |
| `migrations/001_core.sql` | All tables, constraints, indexes, and `updated_at` triggers |
| `migrations/002_rls.sql` | Row Level Security: public read on catalogue tables, owner-only saved items, service-role-only writes |
| `seed.sql` | Clearly labelled **demo/sample** data (8 colleges, 10 courses, 5 exams, 4 scholarships, 2 placement reports) |

## How to run (Supabase SQL Editor)

1. Create a new Supabase project (keep the project URL and keys for the
   backend `.env` — never commit them).
2. Open **SQL Editor → New query** in the Supabase dashboard.
3. Paste the contents of `migrations/001_core.sql` and run it.
4. Paste the contents of `migrations/002_rls.sql` and run it.
5. Paste the contents of `seed.sql` and run it.
6. Verify: `SELECT count(*) FROM colleges;` should return **8**, and
   `SELECT slug, verification_status FROM colleges;` should show all rows
   as `demo`.

Run the files in that order — `002_rls.sql` and `seed.sql` depend on the
tables created by `001_core.sql`. The seed is re-runnable
(`ON CONFLICT DO NOTHING` / `WHERE NOT EXISTS`), so running it twice is safe.

## Tables

| Table | What it is for |
| --- | --- |
| `universities` | Parent / affiliating universities (e.g. University of Delhi) |
| `colleges` | Core college entity: identity, location, type, NIRF rank, NAAC grade, hostel flag |
| `college_campuses` | Additional campuses of a college |
| `courses` | Canonical course catalogue (B.Tech CS, MBBS, BBA, …) |
| `specializations` | Specializations within a course (e.g. AI & ML under B.Tech CS) |
| `college_courses` | A college offering a course (+ optional specialization), with fees, intake, eligibility |
| `course_fees` | Detailed fee breakdown (tuition, hostel, mess, exam, transport, other) per college + course + academic year |
| `placement_reports` | Placement statistics (percentage, highest / average / median package) per college + academic year |
| `recruiters` | Companies that recruit from a college |
| `entrance_exams` | Entrance exams (JEE Main, NEET, CUET, CLAT, …) |
| `exam_dates` | Key dates for an exam (application, exam day, result, …) |
| `scholarships` | Scholarship / financial-aid schemes |
| `reviews` | Student / alumni reviews (rating 1–5) |
| `saved_colleges` | User-bookmarked colleges (owner only, via RLS) |
| `saved_comparisons` | User-saved comparisons of 2–5 colleges (owner only, via RLS) |
| `data_sources` | Registry of sources backing verification claims (NIRF, NTA, …) |
| `data_verification_history` | Audit trail of verification decisions per entity (service-role only) |
| `audit_logs` | Append-only log of consequential actions (service-role only) |

## Verification model

College-data tables carry `verification_status` with one of:
`officially_verified`, `independently_corroborated`, `college_reported`,
`student_reported`, `pending_verification`, `outdated`, `rejected`, `demo`
— plus `source_url`, `academic_year`, and `last_updated`.

## RLS summary

- **Public read** (anon + authenticated): colleges, universities,
  college_campuses, courses, specializations, college_courses, course_fees,
  placement_reports, recruiters, entrance_exams, exam_dates, scholarships,
  reviews, data_sources.
- **Owner only** (`auth.uid() = user_id`, authenticated): `saved_colleges`,
  `saved_comparisons` (SELECT / INSERT / DELETE).
- **Service-role only** (no public policies): all writes to college-data
  tables, and all access to `audit_logs` and `data_verification_history`.
  The backend uses the service-role key; it bypasses RLS.

## Demo data — must be replaced before production

Everything in `seed.sql` is **demo/sample data, not verified**:

- Only name / city / state / type / established year / affiliation of the
  8 colleges are real, stable public facts.
- **All numeric values** (fees, packages, NIRF ranks) are samples stored
  with `verification_status = 'demo'`. The UI must show a visible
  "Demo data — not verified" badge wherever they appear.
- **Exam dates are sample dates**, labelled as such in their description.
  They are not official dates.
- Recruiter and scholarship rows are samples, not verified claims.

Before production use, replace every `verification_status = 'demo'` row with
verified data, set its `source_url` and `last_updated`, and record the
decision in `data_verification_history`.

## Migrations 013–014 (Discovery & Detailed Profile)

Run `013_discovery_profile.sql` then `014_rls_discovery_profile.sql` after
012. Both are re-runnable. Then create a **public** Storage bucket
`college-images` and uncomment/run the guarded policy block at the end of
014 (public read; writes via backend signed URLs / service role).
