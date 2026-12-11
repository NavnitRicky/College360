// Pure calculators for the Phase 4 scholarship / cost tools
// (frontend/src/pages/ScholarshipTools.tsx). No network, no state —
// every figure comes from the caller's real inputs and real college
// data (fees, placements) fetched from the API. Nothing is invented.

export interface CollegeFeeBreakdown {
  tuition_annual?: number | null
  hostel_annual?: number | null
  mess_annual?: number | null
  exam_fee?: number | null
  transport_annual?: number | null
  other_charges?: number | null
}

function num(v: number | null | undefined): number {
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0
}

/**
 * Total cost of a course: every annual component (tuition, hostel,
 * mess, exam fee, transport, other) times the number of years. All
 * components are treated as annual, matching the course_fees table.
 */
export function totalCost(fees: CollegeFeeBreakdown, years: number): number {
  if (!Number.isFinite(years) || years <= 0) return 0
  const annual =
    num(fees.tuition_annual) +
    num(fees.hostel_annual) +
    num(fees.mess_annual) +
    num(fees.exam_fee) +
    num(fees.transport_annual) +
    num(fees.other_charges)
  return Math.round(annual * years)
}

/**
 * Monthly EMI for a loan: standard reducing-balance formula.
 * principal in rupees, annualRatePct in percent per year, months in
 * months. A 0% rate is a straight split; invalid inputs return 0.
 */
export function emi(principal: number, annualRatePct: number, months: number): number {
  if (!Number.isFinite(principal) || principal <= 0) return 0
  if (!Number.isFinite(months) || months <= 0) return 0
  if (!Number.isFinite(annualRatePct) || annualRatePct <= 0) return principal / months
  const r = annualRatePct / 100 / 12
  const factor = Math.pow(1 + r, months)
  return (principal * r * factor) / (factor - 1)
}

export interface RoiResult {
  /** Percentage return on the total cost over `years` at the given package. Null when it cannot be computed. */
  roiPercent: number | null
  /** Years of average salary needed to recover the total cost. Null when it cannot be computed. */
  paybackYears: number | null
}

/**
 * Return on investment for a course: compares the total cost against
 * the average package (LPA) over `years` of work.
 *   roiPercent = ((avgPackage * years − totalCost) / totalCost) × 100
 *   paybackYears = totalCost / avgPackage
 * Returns nulls when totalCost or the package is missing/zero — the
 * UI says so instead of showing a made-up number.
 */
export function roi(totalCostRupees: number, averagePackageLpa: number, years: number): RoiResult {
  if (
    !Number.isFinite(totalCostRupees) ||
    totalCostRupees <= 0 ||
    !Number.isFinite(averagePackageLpa) ||
    averagePackageLpa <= 0 ||
    !Number.isFinite(years) ||
    years <= 0
  ) {
    return { roiPercent: null, paybackYears: null }
  }
  const annualPackage = averagePackageLpa * 100_000
  const roiPercent = ((annualPackage * years - totalCostRupees) / totalCostRupees) * 100
  const paybackYears = totalCostRupees / annualPackage
  return { roiPercent, paybackYears }
}

// ---------------------------------------------------------------------------
// Scholarship eligibility matching — client-side only, and deliberately
// conservative: a scholarship row only carries name / provider /
// category / benefits / eligibility (free text) / deadline / link.
// We match ONLY on fields the row actually has (category + deadline).
// Marks, income and domicile live in the free-text eligibility field,
// which is not machine-readable, so those are always reported as
// "check the official text" — never guessed.
// ---------------------------------------------------------------------------

export interface ScholarshipProfileInput {
  category?: string
  state?: string
  marksPct?: number
  annualIncomeLakh?: number
}

export interface ScholarshipRowInput {
  category?: string | null
  eligibility?: string | null
  deadline?: string | null
}

export interface ScholarshipMatch {
  /** true = no conflicting condition found in the held fields; false = a held field rules it out; null = cannot be decided from the held fields. */
  matched: boolean | null
  reasons: string[]
  /** Conditions the user must check on the official page — never invented here. */
  checkManually: string[]
}

export function matchScholarship(
  scholarship: ScholarshipRowInput,
  profile: ScholarshipProfileInput,
): ScholarshipMatch {
  const reasons: string[] = []
  const checkManually: string[] = []
  let matched: boolean | null = null

  // Deadline is a field the row actually has.
  if (scholarship.deadline) {
    const deadline = new Date(scholarship.deadline)
    if (!Number.isNaN(deadline.getTime()) && deadline.getTime() < Date.now()) {
      return {
        matched: false,
        reasons: [`The deadline (${deadline.toLocaleDateString('en-IN')}) has passed.`],
        checkManually: [],
      }
    }
    reasons.push('Deadline is still open.')
  }

  // Category is a field the row actually has.
  if (scholarship.category && profile.category) {
    if (scholarship.category.trim().toLowerCase() === profile.category.trim().toLowerCase()) {
      reasons.push(`Category matches (${scholarship.category}).`)
      matched = true
    } else {
      return {
        matched: false,
        reasons: [`This scholarship is for the "${scholarship.category}" category.`],
        checkManually: [],
      }
    }
  } else if (scholarship.category && !profile.category) {
    checkManually.push(`This scholarship is for the "${scholarship.category}" category — add your category to check.`)
  } else {
    checkManually.push('The scholarship does not list a category, so category cannot be checked here.')
  }

  // Everything else (marks, income, domicile/state) is only in the
  // free-text eligibility field — never parsed or guessed.
  if (scholarship.eligibility) {
    checkManually.push('Marks, income and domicile conditions are in the official eligibility text — read it on the provider page before applying.')
  } else {
    checkManually.push('No eligibility details are listed — check the official provider page before applying.')
  }
  if (profile.marksPct !== undefined || profile.annualIncomeLakh !== undefined || profile.state) {
    checkManually.push('Your marks, income and state were not auto-matched: College360 only matches on the fields a scholarship row actually carries (category and deadline).')
  }

  if (matched === null) matched = null
  return { matched, reasons, checkManually }
}

// ---------------------------------------------------------------------------
// Formatting helpers
// ---------------------------------------------------------------------------

export function formatINR(rupees: number): string {
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    maximumFractionDigits: 0,
  }).format(rupees)
}

export function formatDate(dateString: string | null | undefined): string {
  if (!dateString) return 'Not published'
  const d = new Date(dateString)
  if (Number.isNaN(d.getTime())) return dateString
  return d.toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric' })
}
