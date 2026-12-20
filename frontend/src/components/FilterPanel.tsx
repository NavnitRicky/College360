import { useEffect, useState } from 'react'
import { RotateCcw } from 'lucide-react'
import { COLLEGE_STREAMS, COURSE_CATEGORIES, INDIAN_STATES } from '../lib/types'
import { Input, Select } from './ui/input'

export interface FilterValues {
  type: string
  state: string
  city: string
  district: string
  university: string
  affiliation: string
  stream: string
  course: string
  specialization: string
  exam: string
  min_fee: string
  max_fee: string
  nirf: string
  naac: string
  ugc: boolean
  aicte: boolean
  hostel: boolean
  placement: boolean
}

export const EMPTY_FILTERS: FilterValues = {
  type: '',
  state: '',
  city: '',
  district: '',
  university: '',
  affiliation: '',
  stream: '',
  course: '',
  specialization: '',
  exam: '',
  min_fee: '',
  max_fee: '',
  nirf: '',
  naac: '',
  ugc: false,
  aicte: false,
  hostel: false,
  placement: false,
}

/** How many filters are actively set (for badges / chips). */
export function countActiveFilters(values: FilterValues): number {
  return Object.values(values).filter((v) => v !== '' && v !== false).length
}

const FEE_PRESETS: { label: string; max: string }[] = [
  { label: 'Under ₹50k', max: '50000' },
  { label: 'Under ₹1L', max: '100000' },
  { label: 'Under ₹2L', max: '200000' },
  { label: 'Under ₹5L', max: '500000' },
]

function SectionTitle({ children }: { children: string }) {
  return (
    <h3 className="text-xs font-bold uppercase tracking-wider text-muted">{children}</h3>
  )
}

/**
 * Explore filter panel — every control is wired to the parent query state
 * (which Explore mirrors into the URL). Selects/checkboxes apply instantly;
 * free-text and fee inputs apply on blur / Enter so typing doesn't fire a
 * request per keystroke. `idPrefix` keeps ids unique when the panel is
 * rendered twice (desktop sidebar + mobile drawer).
 */
export function FilterPanel({
  values,
  onChange,
  onReset,
  idPrefix = 'f',
}: {
  values: FilterValues
  onChange: (next: FilterValues) => void
  onReset: () => void
  idPrefix?: string
}) {
  const set = <K extends keyof FilterValues>(key: K, value: FilterValues[K]) =>
    onChange({ ...values, [key]: value })

  // Drafts for text/fee inputs, re-synced when values change from outside
  // (chip removal, reset, URL navigation).
  const [draft, setDraft] = useState(values)
  useEffect(() => setDraft(values), [values])
  const commit = <K extends keyof FilterValues>(key: K) => {
    const v = draft[key]
    const trimmed = typeof v === 'string' ? v.trim() : v
    if (trimmed !== values[key]) set(key, trimmed as FilterValues[K])
  }
  const textField = (
    key: 'city' | 'district' | 'university' | 'affiliation' | 'specialization' | 'exam',
    label: string,
    placeholder: string,
  ) => (
    <div>
      <label className="label" htmlFor={`${idPrefix}-${key}`}>{label}</label>
      <Input
        id={`${idPrefix}-${key}`}
        value={draft[key]}
        placeholder={placeholder}
        onChange={(e) => setDraft({ ...draft, [key]: e.target.value })}
        onBlur={() => commit(key)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault()
            commit(key)
          }
        }}
      />
    </div>
  )

  const checkField = (
    key: 'ugc' | 'aicte' | 'hostel' | 'placement',
    label: string,
    hint?: string,
  ) => (
    <label className="flex cursor-pointer items-start gap-2.5 rounded-xl border border-slate-200 px-3 py-2.5 transition hover:border-navy-100 hover:bg-navy-50/50">
      <input
        type="checkbox"
        checked={values[key]}
        onChange={(e) => set(key, e.target.checked)}
        className="mt-0.5 h-4 w-4 shrink-0 accent-royal focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
      />
      <span className="min-w-0">
        <span className="block break-words text-sm font-medium text-ink">{label}</span>
        {hint && <span className="block text-xs text-muted">{hint}</span>}
      </span>
    </label>
  )

  const active = countActiveFilters(values)

  return (
    <div className="card space-y-5 p-4 sm:p-5">
      <div className="flex items-center justify-between gap-3">
        <h2 className="section-title min-w-0">
          Filters
          {active > 0 && (
            <span className="ml-2 rounded-full bg-navy px-2 py-0.5 align-middle text-xs font-bold text-white">
              {active}
            </span>
          )}
        </h2>
        <button
          type="button"
          onClick={onReset}
          className="inline-flex min-h-10 shrink-0 items-center gap-1 rounded px-1 text-sm font-medium text-royal hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
        >
          <RotateCcw className="h-3.5 w-3.5" aria-hidden /> Reset all
        </button>
      </div>

      <div className="space-y-3">
        <SectionTitle>Location</SectionTitle>
        <div>
          <label className="label" htmlFor={`${idPrefix}-state`}>State</label>
          <Select id={`${idPrefix}-state`} value={values.state} onChange={(e) => set('state', e.target.value)}>
            <option value="">All states</option>
            {INDIAN_STATES.map((s) => (
              <option key={s} value={s}>{s}</option>
            ))}
          </Select>
        </div>
        {textField('city', 'City', 'e.g. Pune')}
        {textField('district', 'District', 'e.g. Patna')}
      </div>

      <div className="space-y-3 border-t border-slate-100 pt-4">
        <SectionTitle>College</SectionTitle>
        <div>
          <label className="label" htmlFor={`${idPrefix}-type`}>College type</label>
          <Select id={`${idPrefix}-type`} value={values.type} onChange={(e) => set('type', e.target.value)}>
            <option value="">All types</option>
            <option value="government">Government</option>
            <option value="private">Private</option>
            <option value="deemed">Deemed</option>
            <option value="autonomous">Autonomous</option>
          </Select>
        </div>
        <div>
          <label className="label" htmlFor={`${idPrefix}-stream`}>Stream</label>
          <Select id={`${idPrefix}-stream`} value={values.stream} onChange={(e) => set('stream', e.target.value)}>
            <option value="">All streams</option>
            {COLLEGE_STREAMS.map((s) => (
              <option key={s.value} value={s.value}>{s.label}</option>
            ))}
          </Select>
        </div>
        {textField('university', 'University', 'e.g. Savitribai Phule Pune University')}
        {textField('affiliation', 'Affiliation', 'e.g. AICTE, state university')}
      </div>

      <div className="space-y-3 border-t border-slate-100 pt-4">
        <SectionTitle>Courses &amp; admission</SectionTitle>
        <div>
          <label className="label" htmlFor={`${idPrefix}-course`}>Course category</label>
          <Select id={`${idPrefix}-course`} value={values.course} onChange={(e) => set('course', e.target.value)}>
            <option value="">Any category</option>
            {COURSE_CATEGORIES.map((c) => (
              <option key={c} value={c}>{c}</option>
            ))}
          </Select>
        </div>
        {textField('specialization', 'Specialization', 'e.g. Computer Science')}
        {textField('exam', 'Entrance exam', 'e.g. JEE Main, NEET')}
      </div>

      <div className="space-y-3 border-t border-slate-100 pt-4">
        <SectionTitle>Annual fees (₹)</SectionTitle>
        <div className="flex gap-2">
          <Input
            type="number" min={0} inputMode="numeric" placeholder="Min"
            aria-label="Minimum annual fee"
            className="min-w-0 flex-1"
            value={draft.min_fee}
            onChange={(e) => setDraft({ ...draft, min_fee: e.target.value })}
            onBlur={() => commit('min_fee')}
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); commit('min_fee') } }}
          />
          <Input
            type="number" min={0} inputMode="numeric" placeholder="Max"
            aria-label="Maximum annual fee"
            className="min-w-0 flex-1"
            value={draft.max_fee}
            onChange={(e) => setDraft({ ...draft, max_fee: e.target.value })}
            onBlur={() => commit('max_fee')}
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); commit('max_fee') } }}
          />
        </div>
        <div className="flex flex-wrap gap-1.5">
          {FEE_PRESETS.map((p) => (
            <button
              key={p.max}
              type="button"
              aria-pressed={values.max_fee === p.max && !values.min_fee}
              onClick={() => onChange({ ...values, min_fee: '', max_fee: values.max_fee === p.max ? '' : p.max })}
              className={`inline-flex min-h-9 items-center rounded-full border px-2.5 py-1 text-xs font-medium transition focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 ${
                values.max_fee === p.max && !values.min_fee
                  ? 'border-navy bg-navy text-white'
                  : 'border-slate-300 bg-white text-ink hover:border-navy'
              }`}
            >
              {p.label}
            </button>
          ))}
        </div>
        <p className="text-xs text-muted">
          Fee filters match listed course fees; unverified/demo figures are labelled on each college.
        </p>
      </div>

      <div className="space-y-3 border-t border-slate-100 pt-4">
        <SectionTitle>Rankings &amp; accreditation</SectionTitle>
        <div>
          <label className="label" htmlFor={`${idPrefix}-nirf`}>NIRF rank within</label>
          <Select id={`${idPrefix}-nirf`} value={values.nirf} onChange={(e) => set('nirf', e.target.value)}>
            <option value="">Any rank</option>
            <option value="10">Top 10</option>
            <option value="50">Top 50</option>
            <option value="100">Top 100</option>
            <option value="200">Top 200</option>
            <option value="300">Top 300</option>
          </Select>
        </div>
        <div>
          <label className="label" htmlFor={`${idPrefix}-naac`}>NAAC grade</label>
          <Select id={`${idPrefix}-naac`} value={values.naac} onChange={(e) => set('naac', e.target.value)}>
            <option value="">Any grade</option>
            {['A++', 'A+', 'A', 'B++', 'B+', 'B', 'C'].map((g) => (
              <option key={g} value={g}>{g}</option>
            ))}
          </Select>
        </div>
        {checkField('ugc', 'UGC recognized')}
        {checkField('aicte', 'AICTE approved')}
      </div>

      <div className="space-y-3 border-t border-slate-100 pt-4">
        <SectionTitle>Campus &amp; outcomes</SectionTitle>
        {checkField('hostel', 'Hostel available')}
        {checkField('placement', 'Placement data listed', 'Only colleges with placement figures on record')}
      </div>
    </div>
  )
}
