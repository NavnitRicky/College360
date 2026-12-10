-- ============================================================================
-- College360 — Demo seed data
-- ============================================================================
-- *** DEMO / SAMPLE DATA — NOT VERIFIED. DO NOT USE IN PRODUCTION. ***
--
-- This file seeds clearly labelled demo data so the frontend and backend can
-- be built and tested end to end:
--   * The 8 colleges below use real, stable, public facts ONLY for
--     name / city / state / type / established_year / affiliation
--     (per CONTRACT.md).
--   * EVERY numeric value — fees, packages, NIRF ranks — is a SAMPLE value
--     and is stored with verification_status = 'demo'. The UI MUST show a
--     visible "Demo data — not verified" badge wherever demo numerics
--     appear. Never present these numbers as real.
--   * Exam dates below are SAMPLE dates, labelled as such in their
--     description. They are NOT official dates — do not invent or present
--     official admission dates; replace them with the official schedule
--     before production use.
--   * Recruiter and scholarship rows are samples, not verified claims.
--
-- The seed is re-runnable: inserts use ON CONFLICT DO NOTHING where a
-- unique constraint exists, and WHERE NOT EXISTS elsewhere.
--
-- Run order: 001_core.sql, then 002_rls.sql, then this file.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- Universities (affiliating bodies referenced by some colleges)
-- ---------------------------------------------------------------------------
INSERT INTO public.universities (name, type, state, city, website) VALUES
  ('University of Delhi', 'Central University', 'Delhi', 'New Delhi', 'https://www.du.ac.in'),
  ('Manipal Academy of Higher Education', 'Deemed University', 'Karnataka', 'Manipal', 'https://manipal.edu')
ON CONFLICT (name) DO NOTHING;

-- ---------------------------------------------------------------------------
-- Colleges — 8 seed colleges (real stable public facts only)
-- All rows: verification_status = 'demo' because their numeric fields
-- (nirf_rank where set) are SAMPLE values.
-- ---------------------------------------------------------------------------
INSERT INTO public.colleges
  (name, slug, university_id, type, state, city, established_year, affiliation,
   nirf_rank, hostel_available, verification_status, academic_year, description)
VALUES
  ('Indian Institute of Technology Bombay', 'iit-bombay', NULL,
   'government', 'Maharashtra', 'Mumbai', 1958, 'Institute of National Importance',
   3, true, 'demo', '2025-26',
   'Demo row: public facts only (name, city, state, type, founded 1958, Institute of National Importance). NIRF rank is a SAMPLE value.'),
  ('Indian Institute of Technology Delhi', 'iit-delhi', NULL,
   'government', 'Delhi', 'New Delhi', 1961, 'Institute of National Importance',
   2, true, 'demo', '2025-26',
   'Demo row: public facts only (name, city, state, type, founded 1961, Institute of National Importance). NIRF rank is a SAMPLE value.'),
  ('National Institute of Technology Tiruchirappalli', 'nit-trichy', NULL,
   'government', 'Tamil Nadu', 'Tiruchirappalli', 1964, 'Institute of National Importance',
   9, true, 'demo', '2025-26',
   'Demo row: public facts only (name, city, state, type, founded 1964, Institute of National Importance). NIRF rank is a SAMPLE value.'),
  ('Birla Institute of Technology and Science, Pilani', 'bits-pilani', NULL,
   'private', 'Rajasthan', 'Pilani', 1964, 'Deemed University',
   25, true, 'demo', '2025-26',
   'Demo row: public facts only (name, city, state, type, founded 1964, Deemed University). NIRF rank is a SAMPLE value.'),
  ('All India Institute of Medical Sciences, New Delhi', 'aiims-new-delhi', NULL,
   'government', 'Delhi', 'New Delhi', 1956, 'Institute of National Importance',
   NULL, true, 'demo', '2025-26',
   'Demo row: public facts only (name, city, state, type, founded 1956, Institute of National Importance). No NIRF rank seeded.'),
  ('Shri Ram College of Commerce', 'srcc',
   (SELECT id FROM public.universities WHERE name = 'University of Delhi'),
   'government', 'Delhi', 'New Delhi', 1926, 'University of Delhi',
   NULL, true, 'demo', '2025-26',
   'Demo row: public facts only (name, city, state, type, founded 1926, affiliated to University of Delhi). No NIRF rank seeded.'),
  ('Vellore Institute of Technology', 'vit-vellore', NULL,
   'private', 'Tamil Nadu', 'Vellore', 1984, 'Deemed University',
   21, true, 'demo', '2025-26',
   'Demo row: public facts only (name, city, state, type, founded 1984, Deemed University). NIRF rank is a SAMPLE value.'),
  ('Manipal Academy of Higher Education', 'manipal-mahe',
   (SELECT id FROM public.universities WHERE name = 'Manipal Academy of Higher Education'),
   'private', 'Karnataka', 'Manipal', 1953, 'Deemed University',
   56, true, 'demo', '2025-26',
   'Demo row: public facts only (name, city, state, type, founded 1953, Deemed University). NIRF rank is a SAMPLE value.')
ON CONFLICT (slug) DO NOTHING;

-- ---------------------------------------------------------------------------
-- Courses (10) — catalogue entries, no numeric claims
-- ---------------------------------------------------------------------------
INSERT INTO public.courses (name, category, degree, duration_years, description, eligibility, entrance_exams)
SELECT 'B.Tech Computer Science', 'Engineering', 'B.Tech', 4,
  'Undergraduate engineering programme in computer science.',
  '10+2 with Physics, Chemistry and Mathematics.',
  ARRAY['JEE Main', 'JEE Advanced']
WHERE NOT EXISTS (SELECT 1 FROM public.courses WHERE name = 'B.Tech Computer Science');

INSERT INTO public.courses (name, category, degree, duration_years, description, eligibility, entrance_exams)
SELECT 'B.Tech Electronics', 'Engineering', 'B.Tech', 4,
  'Undergraduate engineering programme in electronics and communication.',
  '10+2 with Physics, Chemistry and Mathematics.',
  ARRAY['JEE Main']
WHERE NOT EXISTS (SELECT 1 FROM public.courses WHERE name = 'B.Tech Electronics');

INSERT INTO public.courses (name, category, degree, duration_years, description, eligibility, entrance_exams)
SELECT 'MBBS', 'Medical', 'MBBS', 5.5,
  'Undergraduate medical programme (Bachelor of Medicine, Bachelor of Surgery).',
  '10+2 with Physics, Chemistry and Biology.',
  ARRAY['NEET']
WHERE NOT EXISTS (SELECT 1 FROM public.courses WHERE name = 'MBBS');

INSERT INTO public.courses (name, category, degree, duration_years, description, eligibility, entrance_exams)
SELECT 'BBA', 'Management', 'BBA', 3,
  'Undergraduate programme in business administration.',
  '10+2 in any stream.',
  ARRAY['CUET']
WHERE NOT EXISTS (SELECT 1 FROM public.courses WHERE name = 'BBA');

INSERT INTO public.courses (name, category, degree, duration_years, description, eligibility, entrance_exams)
SELECT 'B.Com (Hons)', 'Commerce', 'B.Com (Hons)', 3,
  'Undergraduate honours programme in commerce.',
  '10+2 in any stream (commerce preferred).',
  ARRAY['CUET']
WHERE NOT EXISTS (SELECT 1 FROM public.courses WHERE name = 'B.Com (Hons)');

INSERT INTO public.courses (name, category, degree, duration_years, description, eligibility, entrance_exams)
SELECT 'BA Economics', 'Arts', 'BA', 3,
  'Undergraduate programme in economics.',
  '10+2 in any stream.',
  ARRAY['CUET']
WHERE NOT EXISTS (SELECT 1 FROM public.courses WHERE name = 'BA Economics');

INSERT INTO public.courses (name, category, degree, duration_years, description, eligibility, entrance_exams)
SELECT 'B.Sc Physics', 'Science', 'B.Sc', 3,
  'Undergraduate programme in physics.',
  '10+2 with Physics and Mathematics.',
  ARRAY['CUET']
WHERE NOT EXISTS (SELECT 1 FROM public.courses WHERE name = 'B.Sc Physics');

INSERT INTO public.courses (name, category, degree, duration_years, description, eligibility, entrance_exams)
SELECT 'LLB', 'Law', 'LLB', 3,
  'Undergraduate law programme.',
  'Bachelor''s degree in any discipline.',
  ARRAY['CLAT']
WHERE NOT EXISTS (SELECT 1 FROM public.courses WHERE name = 'LLB');

INSERT INTO public.courses (name, category, degree, duration_years, description, eligibility, entrance_exams)
SELECT 'B.Pharm', 'Pharmacy', 'B.Pharm', 4,
  'Undergraduate programme in pharmacy.',
  '10+2 with Physics, Chemistry and Biology/Mathematics.',
  ARRAY['NEET', 'CUET']
WHERE NOT EXISTS (SELECT 1 FROM public.courses WHERE name = 'B.Pharm');

INSERT INTO public.courses (name, category, degree, duration_years, description, eligibility, entrance_exams)
SELECT 'B.Arch', 'Architecture', 'B.Arch', 5,
  'Undergraduate programme in architecture.',
  '10+2 with Mathematics.',
  ARRAY['JEE Main']
WHERE NOT EXISTS (SELECT 1 FROM public.courses WHERE name = 'B.Arch');

-- ---------------------------------------------------------------------------
-- Specializations (a few samples)
-- ---------------------------------------------------------------------------
INSERT INTO public.specializations (course_id, name, description)
SELECT id, 'Artificial Intelligence & Machine Learning',
  'Specialization in AI and machine learning within computer science.'
FROM public.courses WHERE name = 'B.Tech Computer Science'
AND NOT EXISTS (
  SELECT 1 FROM public.specializations s
  JOIN public.courses c ON c.id = s.course_id
  WHERE c.name = 'B.Tech Computer Science' AND s.name = 'Artificial Intelligence & Machine Learning'
);

INSERT INTO public.specializations (course_id, name, description)
SELECT id, 'Data Science',
  'Specialization in data science within computer science.'
FROM public.courses WHERE name = 'B.Tech Computer Science'
AND NOT EXISTS (
  SELECT 1 FROM public.specializations s
  JOIN public.courses c ON c.id = s.course_id
  WHERE c.name = 'B.Tech Computer Science' AND s.name = 'Data Science'
);

INSERT INTO public.specializations (course_id, name, description)
SELECT id, 'VLSI Design',
  'Specialization in VLSI design within electronics.'
FROM public.courses WHERE name = 'B.Tech Electronics'
AND NOT EXISTS (
  SELECT 1 FROM public.specializations s
  JOIN public.courses c ON c.id = s.course_id
  WHERE c.name = 'B.Tech Electronics' AND s.name = 'VLSI Design'
);

-- ---------------------------------------------------------------------------
-- college_courses — sample links with SAMPLE annual fees (demo)
-- ---------------------------------------------------------------------------
-- Helper pattern: each insert resolves college/course ids by slug/name and
-- is skipped if the same link already exists.
INSERT INTO public.college_courses
  (college_id, course_id, specialization_id, fees_annual, intake, duration_years, eligibility, verification_status, academic_year)
SELECT
  (SELECT id FROM public.colleges WHERE slug = 'iit-bombay'),
  (SELECT id FROM public.courses WHERE name = 'B.Tech Computer Science'),
  (SELECT s.id FROM public.specializations s JOIN public.courses c ON c.id = s.course_id
    WHERE c.name = 'B.Tech Computer Science' AND s.name = 'Artificial Intelligence & Machine Learning'),
  250000, 120, 4, '10+2 with Physics, Chemistry and Mathematics.', 'demo', '2025-26'
WHERE NOT EXISTS (
  SELECT 1 FROM public.college_courses cc
  WHERE cc.college_id = (SELECT id FROM public.colleges WHERE slug = 'iit-bombay')
    AND cc.course_id = (SELECT id FROM public.courses WHERE name = 'B.Tech Computer Science')
    AND cc.specialization_id = (SELECT s.id FROM public.specializations s JOIN public.courses c ON c.id = s.course_id
      WHERE c.name = 'B.Tech Computer Science' AND s.name = 'Artificial Intelligence & Machine Learning')
);

INSERT INTO public.college_courses
  (college_id, course_id, specialization_id, fees_annual, intake, duration_years, eligibility, verification_status, academic_year)
SELECT
  (SELECT id FROM public.colleges WHERE slug = 'iit-delhi'),
  (SELECT id FROM public.courses WHERE name = 'B.Tech Electronics'),
  NULL, 250000, 90, 4, '10+2 with Physics, Chemistry and Mathematics.', 'demo', '2025-26'
WHERE NOT EXISTS (
  SELECT 1 FROM public.college_courses cc
  WHERE cc.college_id = (SELECT id FROM public.colleges WHERE slug = 'iit-delhi')
    AND cc.course_id = (SELECT id FROM public.courses WHERE name = 'B.Tech Electronics')
    AND cc.specialization_id IS NULL
);

INSERT INTO public.college_courses
  (college_id, course_id, specialization_id, fees_annual, intake, duration_years, eligibility, verification_status, academic_year)
SELECT
  (SELECT id FROM public.colleges WHERE slug = 'nit-trichy'),
  (SELECT id FROM public.courses WHERE name = 'B.Tech Computer Science'),
  NULL, 180000, 110, 4, '10+2 with Physics, Chemistry and Mathematics.', 'demo', '2025-26'
WHERE NOT EXISTS (
  SELECT 1 FROM public.college_courses cc
  WHERE cc.college_id = (SELECT id FROM public.colleges WHERE slug = 'nit-trichy')
    AND cc.course_id = (SELECT id FROM public.courses WHERE name = 'B.Tech Computer Science')
    AND cc.specialization_id IS NULL
);

INSERT INTO public.college_courses
  (college_id, course_id, specialization_id, fees_annual, intake, duration_years, eligibility, verification_status, academic_year)
SELECT
  (SELECT id FROM public.colleges WHERE slug = 'bits-pilani'),
  (SELECT id FROM public.courses WHERE name = 'B.Tech Computer Science'),
  NULL, 450000, 150, 4, '10+2 with Physics, Chemistry and Mathematics.', 'demo', '2025-26'
WHERE NOT EXISTS (
  SELECT 1 FROM public.college_courses cc
  WHERE cc.college_id = (SELECT id FROM public.colleges WHERE slug = 'bits-pilani')
    AND cc.course_id = (SELECT id FROM public.courses WHERE name = 'B.Tech Computer Science')
    AND cc.specialization_id IS NULL
);

INSERT INTO public.college_courses
  (college_id, course_id, specialization_id, fees_annual, intake, duration_years, eligibility, verification_status, academic_year)
SELECT
  (SELECT id FROM public.colleges WHERE slug = 'aiims-new-delhi'),
  (SELECT id FROM public.courses WHERE name = 'MBBS'),
  NULL, 6000, 125, 5.5, '10+2 with Physics, Chemistry and Biology.', 'demo', '2025-26'
WHERE NOT EXISTS (
  SELECT 1 FROM public.college_courses cc
  WHERE cc.college_id = (SELECT id FROM public.colleges WHERE slug = 'aiims-new-delhi')
    AND cc.course_id = (SELECT id FROM public.courses WHERE name = 'MBBS')
    AND cc.specialization_id IS NULL
);

INSERT INTO public.college_courses
  (college_id, course_id, specialization_id, fees_annual, intake, duration_years, eligibility, verification_status, academic_year)
SELECT
  (SELECT id FROM public.colleges WHERE slug = 'srcc'),
  (SELECT id FROM public.courses WHERE name = 'B.Com (Hons)'),
  NULL, 30000, 500, 3, '10+2 in any stream.', 'demo', '2025-26'
WHERE NOT EXISTS (
  SELECT 1 FROM public.college_courses cc
  WHERE cc.college_id = (SELECT id FROM public.colleges WHERE slug = 'srcc')
    AND cc.course_id = (SELECT id FROM public.courses WHERE name = 'B.Com (Hons)')
    AND cc.specialization_id IS NULL
);

INSERT INTO public.college_courses
  (college_id, course_id, specialization_id, fees_annual, intake, duration_years, eligibility, verification_status, academic_year)
SELECT
  (SELECT id FROM public.colleges WHERE slug = 'srcc'),
  (SELECT id FROM public.courses WHERE name = 'BA Economics'),
  NULL, 25000, 200, 3, '10+2 in any stream.', 'demo', '2025-26'
WHERE NOT EXISTS (
  SELECT 1 FROM public.college_courses cc
  WHERE cc.college_id = (SELECT id FROM public.colleges WHERE slug = 'srcc')
    AND cc.course_id = (SELECT id FROM public.courses WHERE name = 'BA Economics')
    AND cc.specialization_id IS NULL
);

INSERT INTO public.college_courses
  (college_id, course_id, specialization_id, fees_annual, intake, duration_years, eligibility, verification_status, academic_year)
SELECT
  (SELECT id FROM public.colleges WHERE slug = 'vit-vellore'),
  (SELECT id FROM public.courses WHERE name = 'B.Tech Computer Science'),
  NULL, 200000, 400, 4, '10+2 with Physics, Chemistry and Mathematics.', 'demo', '2025-26'
WHERE NOT EXISTS (
  SELECT 1 FROM public.college_courses cc
  WHERE cc.college_id = (SELECT id FROM public.colleges WHERE slug = 'vit-vellore')
    AND cc.course_id = (SELECT id FROM public.courses WHERE name = 'B.Tech Computer Science')
    AND cc.specialization_id IS NULL
);

INSERT INTO public.college_courses
  (college_id, course_id, specialization_id, fees_annual, intake, duration_years, eligibility, verification_status, academic_year)
SELECT
  (SELECT id FROM public.colleges WHERE slug = 'vit-vellore'),
  (SELECT id FROM public.courses WHERE name = 'BBA'),
  NULL, 180000, 120, 3, '10+2 in any stream.', 'demo', '2025-26'
WHERE NOT EXISTS (
  SELECT 1 FROM public.college_courses cc
  WHERE cc.college_id = (SELECT id FROM public.colleges WHERE slug = 'vit-vellore')
    AND cc.course_id = (SELECT id FROM public.courses WHERE name = 'BBA')
    AND cc.specialization_id IS NULL
);

INSERT INTO public.college_courses
  (college_id, course_id, specialization_id, fees_annual, intake, duration_years, eligibility, verification_status, academic_year)
SELECT
  (SELECT id FROM public.colleges WHERE slug = 'manipal-mahe'),
  (SELECT id FROM public.courses WHERE name = 'B.Tech Computer Science'),
  NULL, 350000, 240, 4, '10+2 with Physics, Chemistry and Mathematics.', 'demo', '2025-26'
WHERE NOT EXISTS (
  SELECT 1 FROM public.college_courses cc
  WHERE cc.college_id = (SELECT id FROM public.colleges WHERE slug = 'manipal-mahe')
    AND cc.course_id = (SELECT id FROM public.courses WHERE name = 'B.Tech Computer Science')
    AND cc.specialization_id IS NULL
);

-- ---------------------------------------------------------------------------
-- course_fees — sample fee breakdowns (demo)
-- ---------------------------------------------------------------------------
INSERT INTO public.course_fees
  (college_id, course_id, tuition_annual, hostel_annual, mess_annual, exam_fee,
   transport_annual, other_charges, academic_year, verification_status)
SELECT
  (SELECT id FROM public.colleges WHERE slug = 'iit-bombay'),
  (SELECT id FROM public.courses WHERE name = 'B.Tech Computer Science'),
  200000, 20000, 25000, 2000, 0, 3000, '2025-26', 'demo'
WHERE NOT EXISTS (
  SELECT 1 FROM public.course_fees cf
  WHERE cf.college_id = (SELECT id FROM public.colleges WHERE slug = 'iit-bombay')
    AND cf.course_id = (SELECT id FROM public.courses WHERE name = 'B.Tech Computer Science')
    AND cf.academic_year = '2025-26'
);

INSERT INTO public.course_fees
  (college_id, course_id, tuition_annual, hostel_annual, mess_annual, exam_fee,
   transport_annual, other_charges, academic_year, verification_status)
SELECT
  (SELECT id FROM public.colleges WHERE slug = 'vit-vellore'),
  (SELECT id FROM public.courses WHERE name = 'B.Tech Computer Science'),
  175000, 60000, 45000, 3000, 0, 5000, '2025-26', 'demo'
WHERE NOT EXISTS (
  SELECT 1 FROM public.course_fees cf
  WHERE cf.college_id = (SELECT id FROM public.colleges WHERE slug = 'vit-vellore')
    AND cf.course_id = (SELECT id FROM public.courses WHERE name = 'B.Tech Computer Science')
    AND cf.academic_year = '2025-26'
);

-- ---------------------------------------------------------------------------
-- Entrance exams (demo) + SAMPLE exam dates
-- ---------------------------------------------------------------------------
INSERT INTO public.entrance_exams
  (name, slug, conducting_body, description, eligibility, exam_pattern, website,
   verification_status, academic_year)
VALUES
  ('JEE Main', 'jee-main', 'National Testing Agency (NTA)',
   'National-level engineering entrance exam for admission to NITs, IIITs and other institutes. Demo row — details must be verified against the official NTA site.',
   '10+2 with Physics, Chemistry and Mathematics.',
   'Computer-based test with Physics, Chemistry and Mathematics sections.',
   'https://jeemain.nta.ac.in', 'demo', '2025-26'),
  ('JEE Advanced', 'jee-advanced', 'Indian Institutes of Technology (IITs)',
   'Entrance exam for admission to the IITs, open to JEE Main qualifiers. Demo row — details must be verified against the official site.',
   'Must qualify JEE Main and be among the top candidates.',
   'Two computer-based papers covering Physics, Chemistry and Mathematics.',
   'https://jeeadv.ac.in', 'demo', '2025-26'),
  ('NEET', 'neet', 'National Testing Agency (NTA)',
   'National-level medical entrance exam for MBBS and other medical courses. Demo row — details must be verified against the official NTA site.',
   '10+2 with Physics, Chemistry and Biology.',
   'Pen-and-paper test with Physics, Chemistry and Biology sections.',
   'https://neet.nta.nic.in', 'demo', '2025-26'),
  ('CUET', 'cuet', 'National Testing Agency (NTA)',
   'Common University Entrance Test for admission to central and other participating universities. Demo row — details must be verified against the official NTA site.',
   '10+2 in the relevant stream.',
   'Computer-based test with language, domain-subject and general-test sections.',
   'https://cuet.nta.ac.in', 'demo', '2025-26'),
  ('CLAT', 'clat', 'Consortium of National Law Universities',
   'Common Law Admission Test for admission to National Law Universities. Demo row — details must be verified against the official site.',
   '10+2 in any stream (UG); bachelor''s degree (PG).',
   'Computer-based test covering English, current affairs, legal reasoning, logical reasoning and quantitative techniques.',
   'https://consortiumofnlus.ac.in', 'demo', '2025-26')
ON CONFLICT (slug) DO NOTHING;

-- SAMPLE dates — NOT official dates. Replace with the official schedule
-- before production use. Each description says so explicitly.
INSERT INTO public.exam_dates (exam_id, event_name, event_date, description)
SELECT id, 'Application window opens', DATE '2026-01-15',
  'SAMPLE DATE — not an official date. Replace with the official schedule before production use.'
FROM public.entrance_exams WHERE slug = 'jee-main'
AND NOT EXISTS (
  SELECT 1 FROM public.exam_dates ed
  JOIN public.entrance_exams e ON e.id = ed.exam_id
  WHERE e.slug = 'jee-main' AND ed.event_name = 'Application window opens'
);

INSERT INTO public.exam_dates (exam_id, event_name, event_date, description)
SELECT id, 'Exam (Session 1)', DATE '2026-02-10',
  'SAMPLE DATE — not an official date. Replace with the official schedule before production use.'
FROM public.entrance_exams WHERE slug = 'jee-main'
AND NOT EXISTS (
  SELECT 1 FROM public.exam_dates ed
  JOIN public.entrance_exams e ON e.id = ed.exam_id
  WHERE e.slug = 'jee-main' AND ed.event_name = 'Exam (Session 1)'
);

INSERT INTO public.exam_dates (exam_id, event_name, event_date, description)
SELECT id, 'Result declaration', DATE '2026-03-05',
  'SAMPLE DATE — not an official date. Replace with the official schedule before production use.'
FROM public.entrance_exams WHERE slug = 'jee-main'
AND NOT EXISTS (
  SELECT 1 FROM public.exam_dates ed
  JOIN public.entrance_exams e ON e.id = ed.exam_id
  WHERE e.slug = 'jee-main' AND ed.event_name = 'Result declaration'
);

INSERT INTO public.exam_dates (exam_id, event_name, event_date, description)
SELECT id, 'Application window opens', DATE '2026-03-01',
  'SAMPLE DATE — not an official date. Replace with the official schedule before production use.'
FROM public.entrance_exams WHERE slug = 'neet'
AND NOT EXISTS (
  SELECT 1 FROM public.exam_dates ed
  JOIN public.entrance_exams e ON e.id = ed.exam_id
  WHERE e.slug = 'neet' AND ed.event_name = 'Application window opens'
);

INSERT INTO public.exam_dates (exam_id, event_name, event_date, description)
SELECT id, 'Exam day', DATE '2026-05-10',
  'SAMPLE DATE — not an official date. Replace with the official schedule before production use.'
FROM public.entrance_exams WHERE slug = 'neet'
AND NOT EXISTS (
  SELECT 1 FROM public.exam_dates ed
  JOIN public.entrance_exams e ON e.id = ed.exam_id
  WHERE e.slug = 'neet' AND ed.event_name = 'Exam day'
);

INSERT INTO public.exam_dates (exam_id, event_name, event_date, description)
SELECT id, 'Application window opens', DATE '2026-02-20',
  'SAMPLE DATE — not an official date. Replace with the official schedule before production use.'
FROM public.entrance_exams WHERE slug = 'cuet'
AND NOT EXISTS (
  SELECT 1 FROM public.exam_dates ed
  JOIN public.entrance_exams e ON e.id = ed.exam_id
  WHERE e.slug = 'cuet' AND ed.event_name = 'Application window opens'
);

-- ---------------------------------------------------------------------------
-- Scholarships (demo — sample schemes; verify against official sources)
-- ---------------------------------------------------------------------------
INSERT INTO public.scholarships
  (name, provider, category, benefits, eligibility, deadline, official_link,
   verification_status, academic_year)
SELECT
  'Central Sector Scholarship (Demo)', 'Ministry of Education, Government of India',
  'Merit-based',
  'Sample benefit: annual scholarship for meritorious students — verify the amount and terms against the official scheme before production use.',
  'Sample eligibility: top 20th percentile in Class XII board exams — verify against the official scheme.',
  DATE '2026-10-31', 'https://scholarships.gov.in', 'demo', '2025-26'
WHERE NOT EXISTS (SELECT 1 FROM public.scholarships WHERE name = 'Central Sector Scholarship (Demo)');

INSERT INTO public.scholarships
  (name, provider, category, benefits, eligibility, deadline, official_link,
   verification_status, academic_year)
SELECT
  'AICTE Pragati Scholarship for Girls (Demo)', 'AICTE',
  'Girls in technical education',
  'Sample benefit: tuition fee support for girl students in technical courses — verify against the official scheme.',
  'Sample eligibility: girl students admitted to the first year of a technical diploma/degree programme — verify against the official scheme.',
  DATE '2026-11-30', 'https://www.aicte-india.org', 'demo', '2025-26'
WHERE NOT EXISTS (SELECT 1 FROM public.scholarships WHERE name = 'AICTE Pragati Scholarship for Girls (Demo)');

INSERT INTO public.scholarships
  (name, provider, category, benefits, eligibility, deadline, official_link,
   verification_status, academic_year)
SELECT
  'INSPIRE Scholarship (Demo)', 'Department of Science & Technology, Government of India',
  'Science',
  'Sample benefit: annual scholarship for students pursuing natural and basic sciences — verify against the official scheme.',
  'Sample eligibility: top performers in Class XII science stream pursuing B.Sc./M.Sc. — verify against the official scheme.',
  DATE '2026-09-30', 'https://online-inspire.gov.in', 'demo', '2025-26'
WHERE NOT EXISTS (SELECT 1 FROM public.scholarships WHERE name = 'INSPIRE Scholarship (Demo)');

INSERT INTO public.scholarships
  (name, provider, category, benefits, eligibility, deadline, official_link,
   verification_status, academic_year)
SELECT
  'Merit-cum-Means Scholarship (Demo)', 'Ministry of Minority Affairs, Government of India',
  'Need + merit',
  'Sample benefit: financial assistance for professional and technical courses — verify against the official scheme.',
  'Sample eligibility: students from notified minority communities with family income below the official threshold — verify against the official scheme.',
  DATE '2026-10-15', 'https://scholarships.gov.in', 'demo', '2025-26'
WHERE NOT EXISTS (SELECT 1 FROM public.scholarships WHERE name = 'Merit-cum-Means Scholarship (Demo)');

-- ---------------------------------------------------------------------------
-- Placement reports (demo — SAMPLE figures, not real)
-- ---------------------------------------------------------------------------
INSERT INTO public.placement_reports
  (college_id, academic_year, placement_percentage, highest_package_lpa,
   average_package_lpa, median_package_lpa, verification_status)
SELECT
  (SELECT id FROM public.colleges WHERE slug = 'iit-bombay'),
  '2024-25', 85.00, 60.00, 22.50, 18.00, 'demo'
WHERE NOT EXISTS (
  SELECT 1 FROM public.placement_reports pr
  WHERE pr.college_id = (SELECT id FROM public.colleges WHERE slug = 'iit-bombay')
    AND pr.academic_year = '2024-25'
);

INSERT INTO public.placement_reports
  (college_id, academic_year, placement_percentage, highest_package_lpa,
   average_package_lpa, median_package_lpa, verification_status)
SELECT
  (SELECT id FROM public.colleges WHERE slug = 'vit-vellore'),
  '2024-25', 78.00, 45.00, 9.50, 7.50, 'demo'
WHERE NOT EXISTS (
  SELECT 1 FROM public.placement_reports pr
  WHERE pr.college_id = (SELECT id FROM public.colleges WHERE slug = 'vit-vellore')
    AND pr.academic_year = '2024-25'
);

-- ---------------------------------------------------------------------------
-- Recruiters (sample — typical recruiters, not verified placement claims)
-- ---------------------------------------------------------------------------
INSERT INTO public.recruiters (college_id, name, sector)
SELECT (SELECT id FROM public.colleges WHERE slug = 'iit-bombay'),
  'Tata Consultancy Services', 'Technology'
WHERE NOT EXISTS (
  SELECT 1 FROM public.recruiters r
  WHERE r.college_id = (SELECT id FROM public.colleges WHERE slug = 'iit-bombay')
    AND r.name = 'Tata Consultancy Services'
);

INSERT INTO public.recruiters (college_id, name, sector)
SELECT (SELECT id FROM public.colleges WHERE slug = 'iit-bombay'),
  'Infosys', 'Technology'
WHERE NOT EXISTS (
  SELECT 1 FROM public.recruiters r
  WHERE r.college_id = (SELECT id FROM public.colleges WHERE slug = 'iit-bombay')
    AND r.name = 'Infosys'
);

INSERT INTO public.recruiters (college_id, name, sector)
SELECT (SELECT id FROM public.colleges WHERE slug = 'iit-bombay'),
  'Goldman Sachs', 'Finance'
WHERE NOT EXISTS (
  SELECT 1 FROM public.recruiters r
  WHERE r.college_id = (SELECT id FROM public.colleges WHERE slug = 'iit-bombay')
    AND r.name = 'Goldman Sachs'
);

INSERT INTO public.recruiters (college_id, name, sector)
SELECT (SELECT id FROM public.colleges WHERE slug = 'vit-vellore'),
  'Cognizant', 'Technology'
WHERE NOT EXISTS (
  SELECT 1 FROM public.recruiters r
  WHERE r.college_id = (SELECT id FROM public.colleges WHERE slug = 'vit-vellore')
    AND r.name = 'Cognizant'
);

INSERT INTO public.recruiters (college_id, name, sector)
SELECT (SELECT id FROM public.colleges WHERE slug = 'vit-vellore'),
  'Wipro', 'Technology'
WHERE NOT EXISTS (
  SELECT 1 FROM public.recruiters r
  WHERE r.college_id = (SELECT id FROM public.colleges WHERE slug = 'vit-vellore')
    AND r.name = 'Wipro'
);

-- ---------------------------------------------------------------------------
-- Data sources registry (where verified data should come from)
-- ---------------------------------------------------------------------------
INSERT INTO public.data_sources (name, url, type)
SELECT 'NIRF (National Institutional Ranking Framework)', 'https://www.nirfindia.org', 'Official ranking'
WHERE NOT EXISTS (SELECT 1 FROM public.data_sources WHERE name = 'NIRF (National Institutional Ranking Framework)');

INSERT INTO public.data_sources (name, url, type)
SELECT 'National Testing Agency (NTA)', 'https://nta.ac.in', 'Official exam body'
WHERE NOT EXISTS (SELECT 1 FROM public.data_sources WHERE name = 'National Testing Agency (NTA)');

INSERT INTO public.data_sources (name, url, type)
SELECT 'National Scholarship Portal', 'https://scholarships.gov.in', 'Official scholarship portal'
WHERE NOT EXISTS (SELECT 1 FROM public.data_sources WHERE name = 'National Scholarship Portal');

-- ---------------------------------------------------------------------------
-- End of demo seed. Remember: replace every verification_status = 'demo'
-- row with verified data (and update its source_url / last_updated) before
-- production use.
-- ---------------------------------------------------------------------------
