import { COURSE_CATEGORIES, INDIAN_STATES } from '../lib/types'
import { Input, Select } from './ui/input'

export interface FilterValues {
  type: string
  state: string
  min_fee: string
  max_fee: string
  nirf: string
  naac: string
  hostel: boolean
  course: string
}

export const EMPTY_FILTERS: FilterValues = {
  type: '',
  state: '',
  min_fee: '',
  max_fee: '',
  nirf: '',
  naac: '',
  hostel: false,
  course: '',
}

/** Explore filter panel — every control is wired to the parent query state. */
export function FilterPanel({
  values,
  onChange,
  onReset,
}: {
  values: FilterValues
  onChange: (next: FilterValues) => void
  onReset: () => void
}) {
  const set = <K extends keyof FilterValues>(key: K, value: FilterValues[K]) =>
    onChange({ ...values, [key]: value })

  return (
    <div className="card space-y-4 p-5">
      <div className="flex items-center justify-between">
        <h2 className="section-title">Filters</h2>
        <button
          type="button"
          onClick={onReset}
          className="rounded text-sm font-medium text-royal hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
        >
          Reset all
        </button>
      </div>

      <div>
        <label className="label" htmlFor="f-type">College type</label>
        <Select id="f-type" value={values.type} onChange={(e) => set('type', e.target.value)}>
          <option value="">All types</option>
          <option value="government">Government</option>
          <option value="private">Private</option>
          <option value="deemed">Deemed</option>
          <option value="autonomous">Autonomous</option>
        </Select>
      </div>

      <div>
        <label className="label" htmlFor="f-state">State</label>
        <Select id="f-state" value={values.state} onChange={(e) => set('state', e.target.value)}>
          <option value="">All states</option>
          {INDIAN_STATES.map((s) => (
            <option key={s} value={s}>{s}</option>
          ))}
        </Select>
      </div>

      <div>
        <span className="label">Annual fees (₹)</span>
        <div className="flex gap-2">
          <Input
            type="number" min={0} inputMode="numeric" placeholder="Min"
            aria-label="Minimum annual fee"
            value={values.min_fee}
            onChange={(e) => set('min_fee', e.target.value)}
          />
          <Input
            type="number" min={0} inputMode="numeric" placeholder="Max"
            aria-label="Maximum annual fee"
            value={values.max_fee}
            onChange={(e) => set('max_fee', e.target.value)}
          />
        </div>
        <p className="mt-1 text-xs text-muted">Fee figures in seed data are demo values.</p>
      </div>

      <div>
        <label className="label" htmlFor="f-nirf">NIRF rank within</label>
        <Select id="f-nirf" value={values.nirf} onChange={(e) => set('nirf', e.target.value)}>
          <option value="">Any rank</option>
          <option value="10">Top 10</option>
          <option value="50">Top 50</option>
          <option value="100">Top 100</option>
          <option value="200">Top 200</option>
        </Select>
      </div>

      <div>
        <label className="label" htmlFor="f-naac">NAAC grade</label>
        <Select id="f-naac" value={values.naac} onChange={(e) => set('naac', e.target.value)}>
          <option value="">Any grade</option>
          {['A++', 'A+', 'A', 'B++', 'B+', 'B'].map((g) => (
            <option key={g} value={g}>{g}</option>
          ))}
        </Select>
      </div>

      <div>
        <label className="label" htmlFor="f-course">Course category</label>
        <Select id="f-course" value={values.course} onChange={(e) => set('course', e.target.value)}>
          <option value="">Any category</option>
          {COURSE_CATEGORIES.map((c) => (
            <option key={c} value={c}>{c}</option>
          ))}
        </Select>
      </div>

      <label className="flex cursor-pointer items-center gap-2 text-sm font-medium text-ink">
        <input
          type="checkbox"
          checked={values.hostel}
          onChange={(e) => set('hostel', e.target.checked)}
          className="h-4 w-4 accent-royal"
        />
        Hostel available
      </label>
    </div>
  )
}
