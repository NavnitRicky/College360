// Repeatable-row editors for the college admin form sections (courses,
// fees, placements, facilities, faculty, rankings, accreditations, links,
// nearby places, documents, verification, admissions). One generic editor
// driven by field definitions so every section behaves the same: add a
// row, edit inline, remove a row. Rows keep their server `id` when they
// came from the API so the form can PATCH existing rows, POST new ones and
// DELETE removed ones on save.
import { Plus, Trash2 } from 'lucide-react'
import { Button } from './ui/button'
import { Input, Select, Textarea } from './ui/input'
import type { SectionRow } from '../lib/apiDiscoveryAdmin'

export interface SectionFieldDef {
  key: string
  label: string
  type?: 'text' | 'number' | 'textarea' | 'select' | 'checkbox' | 'date' | 'url' | 'email'
  options?: Array<{ value: string; label: string }>
  placeholder?: string
  hint?: string
  /** Grid span on sm+ screens (of 6 columns). Default 3 (half width). */
  span?: 2 | 3 | 6
  step?: string
  min?: number
  max?: number
}

let clientKeySeq = 0
export function newSectionRow(fields: SectionFieldDef[]): SectionRow {
  const row: SectionRow = { _clientKey: `new-${++clientKeySeq}-${Date.now()}` }
  for (const f of fields) row[f.key] = f.type === 'checkbox' ? false : ''
  return row
}

function rowKey(row: SectionRow, index: number): string {
  if (typeof row.id === 'string' && row.id) return row.id
  if (typeof row._clientKey === 'string') return row._clientKey
  return `row-${index}`
}

const spanClass: Record<number, string> = {
  2: 'sm:col-span-2',
  3: 'sm:col-span-3',
  6: 'sm:col-span-6',
}

export function SectionRowsEditor({
  title,
  description,
  rows,
  fields,
  onChange,
  addLabel,
  emptyText,
  titleKey,
}: {
  title: string
  description?: string
  rows: SectionRow[]
  fields: SectionFieldDef[]
  onChange: (rows: SectionRow[]) => void
  addLabel?: string
  emptyText?: string
  /** Field whose value titles each row card. */
  titleKey?: string
}) {
  const update = (index: number, key: string, value: unknown) => {
    onChange(rows.map((r, i) => (i === index ? { ...r, [key]: value } : r)))
  }
  const remove = (index: number) => onChange(rows.filter((_, i) => i !== index))
  const add = () => onChange([...rows, newSectionRow(fields)])

  return (
    <section aria-label={title}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1 basis-full sm:basis-auto">
          <h3 className="break-words text-base font-semibold tracking-tight text-slate-900">{title}</h3>
          {description && <p className="mt-0.5 max-w-2xl text-sm text-slate-600">{description}</p>}
        </div>
        <Button variant="outline" size="sm" className="w-full sm:w-auto" onClick={add}>
          <Plus className="h-4 w-4" aria-hidden /> {addLabel ?? 'Add row'}
        </Button>
      </div>

      {rows.length === 0 ? (
        <p className="mt-3 rounded-xl border border-dashed border-slate-300 bg-slate-50 px-4 py-5 text-sm text-slate-600">
          {emptyText ?? 'Nothing added yet. Use the button above to add the first row — empty sections are simply left blank on the public profile.'}
        </p>
      ) : (
        <div className="mt-3 space-y-3">
          {rows.map((row, i) => {
            const heading =
              titleKey && typeof row[titleKey] === 'string' && (row[titleKey] as string).trim()
                ? (row[titleKey] as string)
                : `${title.replace(/s$/, '')} ${i + 1}`
            return (
              <div key={rowKey(row, i)} className="rounded-2xl border border-slate-200 bg-white p-3 shadow-sm sm:p-4">
                <div className="mb-3 flex items-center justify-between gap-3">
                  <p className="min-w-0 flex-1 truncate text-sm font-semibold text-ink">
                    {heading}
                    {typeof row.id === 'string' && row.id ? (
                      <span className="ml-2 rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-600">
                        saved
                      </span>
                    ) : (
                      <span className="ml-2 rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-medium text-amber-800">
                        new
                      </span>
                    )}
                  </p>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="shrink-0 text-danger hover:bg-red-50"
                    onClick={() => remove(i)}
                    aria-label={`Remove ${heading}`}
                  >
                    <Trash2 className="h-4 w-4" aria-hidden /> Remove
                  </Button>
                </div>
                <div className="grid gap-3 sm:grid-cols-6">
                  {fields.map((f) => {
                    const value = row[f.key]
                    const id = `${title}-${i}-${f.key}`.replace(/\s+/g, '-')
                    if (f.type === 'checkbox') {
                      return (
                        <label key={f.key} className={`flex min-h-11 items-center gap-2 pt-2 text-sm text-ink sm:pt-6 ${spanClass[f.span ?? 3]}`}>
                          <input
                            id={id}
                            type="checkbox"
                            className="h-4 w-4 rounded border-slate-300 accent-[#1E2A78]"
                            checked={value === true}
                            onChange={(e) => update(i, f.key, e.target.checked)}
                          />
                          {f.label}
                        </label>
                      )
                    }
                    return (
                      <div key={f.key} className={spanClass[f.span ?? 3]}>
                        <label htmlFor={id} className="label">
                          {f.label}
                        </label>
                        {f.type === 'textarea' ? (
                          <Textarea
                            id={id}
                            rows={3}
                            value={typeof value === 'string' ? value : value == null ? '' : String(value)}
                            placeholder={f.placeholder}
                            onChange={(e) => update(i, f.key, e.target.value)}
                          />
                        ) : f.type === 'select' ? (
                          <Select
                            id={id}
                            value={typeof value === 'string' ? value : ''}
                            onChange={(e) => update(i, f.key, e.target.value)}
                          >
                            <option value="">Select…</option>
                            {(f.options ?? []).map((o) => (
                              <option key={o.value} value={o.value}>
                                {o.label}
                              </option>
                            ))}
                          </Select>
                        ) : (
                          <Input
                            id={id}
                            type={f.type ?? 'text'}
                            inputMode={f.type === 'number' ? 'decimal' : undefined}
                            step={f.step}
                            min={f.min}
                            max={f.max}
                            value={
                              typeof value === 'string' || typeof value === 'number' ? value : ''
                            }
                            placeholder={f.placeholder}
                            onChange={(e) => update(i, f.key, e.target.value)}
                          />
                        )}
                        {f.hint && <p className="mt-1 text-xs text-muted">{f.hint}</p>}
                      </div>
                    )
                  })}
                </div>
              </div>
            )
          })}
        </div>
      )}
    </section>
  )
}

// --- Field definitions per section -------------------------------------------
// Field names are what the discovery-admin section CRUD receives. Numbers
// are sent as numbers, blank optional fields as null (converted on save).

export const COURSE_FIELDS: SectionFieldDef[] = [
  { key: 'course_name', label: 'Course name', placeholder: 'B.Tech Computer Science', span: 3 },
  { key: 'degree', label: 'Degree', placeholder: 'B.Tech / B.Sc / MBA', span: 3 },
  { key: 'category', label: 'Category', type: 'select', span: 3, options: ['Engineering','Medical','Management','Computer Science','Commerce','Arts','Science','Law','Design','Agriculture','Pharmacy','Architecture','Education','Diploma','Postgraduate','Doctoral'].map(v=>({value:v,label:v})) },
  { key: 'specialization', label: 'Specialization', placeholder: 'Artificial Intelligence', span: 3 },
  { key: 'duration_years', label: 'Duration (years)', type: 'number', step: '0.5', min: 0, span: 2 },
  { key: 'intake', label: 'Intake (seats)', type: 'number', min: 0, span: 2 },
  { key: 'fees_annual', label: 'Annual fees (₹)', type: 'number', min: 0, span: 2 },
  { key: 'entrance_exam', label: 'Entrance exam', placeholder: 'JEE Main', span: 3 },
  { key: 'official_url', label: 'Official course page', type: 'url', placeholder: 'https://…', span: 3 },
  { key: 'eligibility', label: 'Eligibility', placeholder: '10+2 with Physics, Chemistry, Maths', span: 6 },
  { key: 'admission_process', label: 'Admission process', type: 'textarea', span: 6 },
]

export const ADMISSION_FIELDS: SectionFieldDef[] = [
  { key: 'academic_year', label: 'Academic year', placeholder: '2026-27', span: 3 },
  { key: 'application_fee', label: 'Application fee (₹)', type: 'number', min: 0, span: 3 },
  { key: 'opening_date', label: 'Applications open', type: 'date', span: 2 },
  { key: 'closing_date', label: 'Applications close', type: 'date', span: 2 },
  { key: 'application_deadline', label: 'Deadline', type: 'date', span: 2 },
  { key: 'eligibility', label: 'Eligibility', type: 'textarea', span: 6 },
  { key: 'admission_process', label: 'Admission process', type: 'textarea', span: 6, hint: 'One step per line.' },
  { key: 'documents_required', label: 'Required documents (comma-separated)', placeholder: '10th marksheet, 12th marksheet, ID proof', span: 6 },
  { key: 'counselling_info', label: 'Counselling information', type: 'textarea', span: 6 },
  { key: 'application_url', label: 'Official application URL', type: 'url', placeholder: 'https://…', span: 6 },
  { key: 'admission_contact_name', label: 'Admission contact', span: 2 },
  { key: 'admission_contact_email', label: 'Admission email', type: 'email', span: 2 },
  { key: 'admission_contact_phone', label: 'Admission phone', span: 2 },
]

export const FEE_FIELDS: SectionFieldDef[] = [
  { key: 'course_name', label: 'Applies to course', placeholder: 'All courses / B.Tech', span: 3 },
  { key: 'academic_year', label: 'Academic year', placeholder: '2026-27', span: 3 },
  { key: 'tuition_fee', label: 'Tuition (₹/year)', type: 'number', min: 0, span: 2 },
  { key: 'admission_fee', label: 'Admission fee (₹)', type: 'number', min: 0, span: 2 },
  { key: 'registration_fee', label: 'Registration (₹)', type: 'number', min: 0, span: 2 },
  { key: 'examination_fee', label: 'Examination (₹)', type: 'number', min: 0, span: 2 },
  { key: 'hostel_fee', label: 'Hostel (₹/year)', type: 'number', min: 0, span: 2 },
  { key: 'mess_fee', label: 'Mess (₹/year)', type: 'number', min: 0, span: 2 },
  { key: 'transport_fee', label: 'Transport (₹/year)', type: 'number', min: 0, span: 2 },
  { key: 'other_fee', label: 'Other charges (₹)', type: 'number', min: 0, span: 2 },
  { key: 'total_estimated', label: 'Total estimated annual (₹)', type: 'number', min: 0, span: 3 },
  { key: 'source_name', label: 'Source', placeholder: 'Official fee structure 2026-27', span: 3 },
  { key: 'source_url', label: 'Source URL', type: 'url', placeholder: 'https://…', span: 6 },
]

export const PLACEMENT_FIELDS: SectionFieldDef[] = [
  { key: 'academic_year', label: 'Academic year', placeholder: '2025-26', span: 2 },
  { key: 'department', label: 'Department (blank = overall)', span: 2 },
  { key: 'placement_percentage', label: 'Placed (%)', type: 'number', min: 0, max: 100, step: '0.1', span: 2 },
  { key: 'highest_package_lpa', label: 'Highest package (LPA)', type: 'number', min: 0, step: '0.1', span: 2 },
  { key: 'average_package_lpa', label: 'Average package (LPA)', type: 'number', min: 0, step: '0.1', span: 2 },
  { key: 'median_package_lpa', label: 'Median package (LPA)', type: 'number', min: 0, step: '0.1', span: 2 },
  { key: 'lowest_package_lpa', label: 'Lowest package (LPA, official only)', type: 'number', min: 0, step: '0.1', span: 3 },
  { key: 'source_url', label: 'Source URL', type: 'url', placeholder: 'https://…', span: 3 },
  { key: 'internship_info', label: 'Internship opportunities', type: 'textarea', span: 6, hint: 'Only enter figures from an official placement report — never estimates.' },
]

export const FACILITY_FIELDS: SectionFieldDef[] = [
  { key: 'name', label: 'Facility', placeholder: 'Central library', span: 3 },
  { key: 'facility_type', label: 'Type', type: 'select', span: 3, options: [
    ['library','Library'],['computer_labs','Computer laboratories'],['science_labs','Science laboratories'],
    ['research_centres','Research centres'],['smart_classrooms','Smart classrooms'],['boys_hostel',"Boys' hostel"],
    ['girls_hostel',"Girls' hostel"],['sports','Sports facilities'],['medical','Medical facilities'],
    ['gymnasium','Gymnasium'],['cafeteria','Cafeteria'],['wifi','Wi-Fi'],['transportation','Transportation'],
    ['auditorium','Auditorium'],['seminar_halls','Seminar halls'],['innovation_centre','Innovation centre'],
    ['incubation_centre','Incubation centre'],['student_activity_centre','Student activity centre'],['other','Other'],
  ].map(([value,label])=>({value,label})) },
  { key: 'is_available', label: 'Available', type: 'checkbox', span: 2 },
  { key: 'capacity', label: 'Capacity', placeholder: '500 seats', span: 2 },
  { key: 'image_url', label: 'Photo URL (real photo only)', type: 'url', placeholder: 'https://…', span: 2 },
  { key: 'description', label: 'Description', type: 'textarea', span: 6 },
  { key: 'details', label: 'Additional details', type: 'textarea', span: 6 },
]

export const FACULTY_FIELDS: SectionFieldDef[] = [
  { key: 'name', label: 'Name', placeholder: 'Dr. …', span: 3 },
  { key: 'designation', label: 'Designation', placeholder: 'Professor & HOD', span: 3 },
  { key: 'department', label: 'Department', span: 3 },
  { key: 'qualification', label: 'Qualification', placeholder: 'Ph.D, IIT Delhi', span: 3 },
  { key: 'specialization', label: 'Specialization', span: 3 },
  { key: 'experience_years', label: 'Experience (years)', type: 'number', min: 0, span: 2 },
  { key: 'photo_url', label: 'Photo URL', type: 'url', placeholder: 'https://…', span: 2 },
  { key: 'research_interests', label: 'Research interests', type: 'textarea', span: 6 },
  { key: 'source_url', label: 'Public source URL', type: 'url', placeholder: 'https://…', span: 6 },
]

export const RANKING_FIELDS: SectionFieldDef[] = [
  { key: 'ranking_body', label: 'Ranking body', placeholder: 'NIRF / QS / THE', span: 3 },
  { key: 'rank', label: 'Rank', type: 'number', min: 1, span: 3 },
  { key: 'category', label: 'Category', placeholder: 'Engineering / Overall', span: 3 },
  { key: 'academic_year', label: 'Academic year', placeholder: '2025-26', span: 3 },
  { key: 'source_url', label: 'Source URL', type: 'url', placeholder: 'https://…', span: 6 },
]

export const ACCREDITATION_FIELDS: SectionFieldDef[] = [
  { key: 'body', label: 'Accrediting body', placeholder: 'NAAC / NBA / ABET', span: 3 },
  { key: 'grade', label: 'Grade', placeholder: 'A++', span: 2 },
  { key: 'status', label: 'Status', placeholder: 'Accredited', span: 2 },
  { key: 'valid_until', label: 'Valid until', type: 'date', span: 2 },
  { key: 'source_url', label: 'Source URL', type: 'url', placeholder: 'https://…', span: 6 },
]

export const VERIFICATION_FIELDS: SectionFieldDef[] = [
  { key: 'section', label: 'Section verified', placeholder: 'fees / placements / overall', span: 3 },
  { key: 'status', label: 'Verification status', type: 'select', span: 3, options: [
    { value: 'verified_official', label: 'Verified Official Source' },
    { value: 'admin_verified', label: 'Admin Verified' },
    { value: 'college_submitted', label: 'College Submitted' },
    { value: 'pending_verification', label: 'Pending Verification' },
    { value: 'not_available', label: 'Information Not Available' },
    { value: 'outdated', label: 'Outdated Information' },
  ] },
  { key: 'source_name', label: 'Source', placeholder: 'AISHE 2025-26 export', span: 3 },
  { key: 'academic_year', label: 'Academic year', placeholder: '2026-27', span: 3 },
  { key: 'source_url', label: 'Source URL', type: 'url', placeholder: 'https://…', span: 6 },
  { key: 'notes', label: 'Notes', type: 'textarea', span: 6 },
]

export const LINK_FIELDS: SectionFieldDef[] = [
  { key: 'label', label: 'Label', placeholder: 'Official website / Admission portal', span: 3 },
  { key: 'link_type', label: 'Type', type: 'select', span: 3, options: [
    ['website','Official website'],['admission_portal','Admission portal'],['placements','Placement page'],
    ['examinations','Examination portal'],['academic_calendar','Academic calendar'],['brochure','Brochure'],
    ['prospectus','Prospectus'],['fees','Fees'],['scholarships','Scholarships'],['social','Social media'],['other','Other'],
  ].map(([value,label])=>({value,label})) },
  { key: 'url', label: 'URL', type: 'url', placeholder: 'https://…', span: 6 },
]

export const NEARBY_FIELDS: SectionFieldDef[] = [
  { key: 'name', label: 'Place', placeholder: 'City railway station', span: 3 },
  { key: 'place_type', label: 'Type', type: 'select', span: 3, options: [
    ['railway_station','Railway station'],['airport','Airport'],['bus_station','Bus station'],
    ['hospital','Hospital'],['accommodation','Accommodation'],['other','Other'],
  ].map(([value,label])=>({value,label})) },
  { key: 'distance_km', label: 'Distance (km)', type: 'number', min: 0, step: '0.1', span: 2 },
  { key: 'address', label: 'Address', span: 3 },
  { key: 'map_url', label: 'Map URL', type: 'url', placeholder: 'https://…', span: 6 },
]

export const DOCUMENT_FIELDS: SectionFieldDef[] = [
  { key: 'title', label: 'Document title', placeholder: 'NAAC certificate / Fee structure PDF', span: 3 },
  { key: 'document_type', label: 'Type', type: 'select', span: 3, options: [
    'Accreditation', 'Approval', 'Fees', 'Brochure', 'Prospectus', 'Other',
  ].map((v) => ({ value: v.toLowerCase(), label: v })) },
  { key: 'url', label: 'Document URL', type: 'url', placeholder: 'https://…', span: 6 },
]

/** Gallery categories (canonical backend values, step 9). */
export const IMAGE_CATEGORIES = [
  'main_campus', 'college_building', 'academic_blocks', 'classroom',
  'computer_labs', 'science_labs', 'library', 'auditorium', 'hostel',
  'sports_ground', 'canteen', 'cafeteria', 'gym', 'swimming_pool',
  'seminar_hall', 'transportation', 'campus_events', 'student_activities',
] as const
