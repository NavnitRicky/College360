// /admin/colleges/new and /admin/colleges/:id/edit — 12-step college
// profile builder for the Discovery module.
//
// Flow: fill the steps, optionally save a draft (POST/PUT
// /api/discovery-admin/drafts, reloadable via ?draft=<id>), then Publish:
// create/patch the college, sync every section row (existing rows PATCH,
// new rows POST, removed rows DELETE), upload queued images, and apply
// the chosen publication status (publish / unpublish / archive endpoint).
// Partial failures are reported honestly — nothing is claimed saved that
// the API did not confirm.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { OptionSelect } from '../components/OptionSelect'
import { STATE_OPTIONS } from '../lib/options'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import {
  Archive,
  ArrowLeft,
  ArrowRight,
  Building2,
  Check,
  CheckCircle2,
  Eye,
  EyeOff,
  ImagePlus,
  Loader2,
  Save,
  ShieldAlert,
  Trash2,
  TriangleAlert,
  Upload,
} from 'lucide-react'
import { ApiClientError } from '../lib/api'
import { approvalApi } from '../lib/apiApproval'
import { CollegeStatusPill } from '../components/ApprovalWidgets'
import {
  discoveryAdminApi,
  uploadCollegeImage,
  SECTION_NAMES,
  type CollegeDraft,
  type CollegeInput,
  type CollegeRecord,
  type DiscoveryMe,
  type SectionName,
  type SectionRow,
} from '../lib/apiDiscoveryAdmin'
import { useAuth } from '../context/AuthContext'
import { ErrorState } from '../components/ErrorState'
import { LoadingSkeleton } from '../components/LoadingSkeleton'
import { Button } from '../components/ui/button'
import { Input, Select, Textarea } from '../components/ui/input'
import { Card, CardContent, CardHeader } from '../components/ui/card'
import { Badge } from '../components/ui/badge'
import {
  ACCREDITATION_FIELDS,
  ADMISSION_FIELDS,
  COURSE_FIELDS,
  DOCUMENT_FIELDS,
  FACILITY_FIELDS,
  FACULTY_FIELDS,
  FEE_FIELDS,
  IMAGE_CATEGORIES,
  LINK_FIELDS,
  NEARBY_FIELDS,
  PLACEMENT_FIELDS,
  RANKING_FIELDS,
  SectionRowsEditor,
  VERIFICATION_FIELDS,
  type SectionFieldDef,
} from '../components/AdminCollegeSections'

const STEPS = [
  'Basic & about',
  'Address & contact',
  'Recognition',
  'Courses',
  'Admissions',
  'Fees',
  'Placements',
  'Infrastructure',
  'Campus images',
  'Faculty',
  'Links & nearby',
  'Preview & publish',
] as const

const SECTION_DEFS: Partial<Record<SectionName, SectionFieldDef[]>> = {
  courses: COURSE_FIELDS,
  admissions: ADMISSION_FIELDS,
  fees: FEE_FIELDS,
  placements: PLACEMENT_FIELDS,
  facilities: FACILITY_FIELDS,
  faculty: FACULTY_FIELDS,
  rankings: RANKING_FIELDS,
  accreditations: ACCREDITATION_FIELDS,
  verification: VERIFICATION_FIELDS,
  links: LINK_FIELDS,
  nearby: NEARBY_FIELDS,
  documents: DOCUMENT_FIELDS,
}

type Fields = Record<string, string>
type Flags = Record<string, boolean>
type Sections = Record<SectionName, SectionRow[]>

const emptySections = (): Sections =>
  Object.fromEntries(SECTION_NAMES.map((s) => [s, []])) as unknown as Sections

const DEFAULT_FIELDS: Fields = {
  name: '', slug: '', type: 'private', stream: '', description: '',
  about_overview: '', about_history: '', about_vision: '',
  logo_url: '', cover_url: '',
  address: '', city: '', district: '', state: '', latitude: '', longitude: '',
  map_url: '', website: '', phone: '', email: '',
  admission_contact_name: '', admission_email: '', admission_phone: '',
  affiliation: '', established_year: '', naac_grade: '', nirf_rank: '',
  verification_status: 'pending_verification', source_url: '', academic_year: '',
}

const DEFAULT_FLAGS: Flags = {
  participating: false,
  hostel_available: false,
  ugc_recognized: false,
  aicte_approved: false,
}

interface PendingImage {
  key: string
  file: File
  preview: string
  category: string
  caption: string
}

interface PendingBrand {
  field: 'logo_url' | 'cover_url'
  file: File
  preview: string
}

function errText(e: unknown): string {
  if (e instanceof ApiClientError) {
    if (e.status === 409) return `${e.message} A college with this name already exists in this city — edit that profile instead of creating a duplicate.`
    if (e.status === 503) return `${e.message} (Image storage bucket may not be created yet — you can paste image URLs instead and upload files later.)`
    if (e.status === 403) return `${e.message} You may not have admin rights for this college.`
    return e.message
  }
  return e instanceof Error ? e.message : 'Something went wrong. Please try again.'
}

const str = (v: unknown): string => (v == null ? '' : String(v))

/** Convert an editor row into an API payload: numbers as numbers, blanks as null. */
function cleanRow(row: SectionRow, defs: SectionFieldDef[]): SectionRow {
  const out: SectionRow = {}
  for (const f of defs) {
    const v = row[f.key]
    if (f.type === 'checkbox') out[f.key] = v === true
    else if (f.type === 'number') {
      const n = typeof v === 'number' ? v : v === '' || v == null ? NaN : Number(v)
      out[f.key] = Number.isFinite(n) ? n : null
    } else {
      const s = typeof v === 'string' ? v.trim() : v == null ? '' : String(v)
      out[f.key] = s === '' ? null : s
    }
  }
  // Preserve server fields the editor does not show (e.g. image storage_path).
  if (typeof row.storage_path === 'string') out.storage_path = row.storage_path
  return out
}

function isRowEmpty(row: SectionRow, defs: SectionFieldDef[]): boolean {
  return defs.every((f) => {
    const v = row[f.key]
    return v == null || v === '' || v === false
  })
}

function Field({
  label, children, hint, className = '',
}: {
  label: string
  children: React.ReactNode
  hint?: string
  className?: string
}) {
  return (
    <div className={className}>
      <label className="label">{label}</label>
      {children}
      {hint && <p className="mt-1 text-xs text-muted">{hint}</p>}
    </div>
  )
}

export function AdminCollegeFormPage() {
  const { id: routeId } = useParams()
  const [searchParams, setSearchParams] = useSearchParams()
  const navigate = useNavigate()
  const { getToken } = useAuth()

  const [step, setStep] = useState(0)
  const [fields, setFields] = useState<Fields>({ ...DEFAULT_FIELDS })
  const [flags, setFlags] = useState<Flags>({ ...DEFAULT_FLAGS })
  const [sections, setSections] = useState<Sections>(emptySections)
  const [originalIds, setOriginalIds] = useState<Record<SectionName, string[]>>(
    () => Object.fromEntries(SECTION_NAMES.map((s) => [s, []])) as unknown as Record<SectionName, string[]>,
  )
  const [desiredStatus, setDesiredStatus] = useState<'draft' | 'published' | 'archived'>('draft')
  const [currentStatus, setCurrentStatus] = useState<string | null>(null)
  const [savedCollege, setSavedCollege] = useState<CollegeRecord | null>(null)
  const [draftId, setDraftId] = useState<string | null>(searchParams.get('draft'))
  const [drafts, setDrafts] = useState<CollegeDraft[]>([])
  const [pendingImages, setPendingImages] = useState<PendingImage[]>([])
  const [pendingBrand, setPendingBrand] = useState<PendingBrand[]>([])
  const [me, setMe] = useState<DiscoveryMe | null>(null)
  const [meError, setMeError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<unknown>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [errors, setErrors] = useState<string[]>([])
  const [newImage, setNewImage] = useState({ url: '', category: 'main_campus', caption: '' })
  const fileInputRef = useRef<HTMLInputElement>(null)
  const brandInputRef = useRef<HTMLInputElement>(null)
  const brandTargetRef = useRef<'logo_url' | 'cover_url'>('logo_url')

  const collegeId = routeId ?? savedCollege?.id ?? null
  const isSuper = me?.isSuperAdmin === true
  const set = (key: string) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) =>
    setFields((f) => ({ ...f, [key]: e.target.value }))
  const setFlag = (key: string) => (e: React.ChangeEvent<HTMLInputElement>) =>
    setFlags((f) => ({ ...f, [key]: e.target.checked }))
  const setSection = (name: SectionName) => (rows: SectionRow[]) =>
    setSections((s) => ({ ...s, [name]: rows }))

  const tokenOrThrow = useCallback(async (): Promise<string> => {
    const token = await getToken()
    if (!token) throw new ApiClientError('You are signed out. Sign in again to continue.', 401)
    return token
  }, [getToken])

  const applyFull = useCallback((college: CollegeRecord, secs: Sections) => {
    setSavedCollege(college)
    setFields((prev) => {
      const next = { ...prev }
      for (const k of Object.keys(DEFAULT_FIELDS)) next[k] = str(college[k])
      if (Array.isArray(college.stream)) next.stream = str(college.stream[0])
      if (!next.about_overview) next.about_overview = str(college.campus_overview)
      if (!next.type) next.type = 'private'
      if (!next.verification_status) next.verification_status = 'pending_verification'
      return next
    })
    setFlags({
      participating: college.participating === true,
      hostel_available: college.hostel_available === true,
      ugc_recognized: college.ugc_recognized === true,
      aicte_approved: college.aicte_approved === true,
    })
    setSections(secs)
    setOriginalIds(
      Object.fromEntries(
        SECTION_NAMES.map((s) => [s, secs[s].map((r) => r.id).filter((x): x is string => Boolean(x))]),
      ) as Record<SectionName, string[]>,
    )
    const status = college.status ?? college.publication_status ?? null
    setCurrentStatus(status)
    if (status === 'published' || status === 'archived') setDesiredStatus(status)
    else if (status) setDesiredStatus('draft')
  }, [])

  const applyDraftData = useCallback((data: Record<string, unknown>) => {
    if (data.college && typeof data.college === 'object') {
      setFields({ ...DEFAULT_FIELDS, ...(data.college as Fields) })
    }
    if (data.flags && typeof data.flags === 'object') {
      setFlags({ ...DEFAULT_FLAGS, ...(data.flags as Flags) })
    }
    if (data.sections && typeof data.sections === 'object') {
      const secs = emptySections()
      for (const s of SECTION_NAMES) {
        const rows = (data.sections as Record<string, unknown>)[s]
        if (Array.isArray(rows)) secs[s] = rows as SectionRow[]
      }
      setSections(secs)
      setOriginalIds(
        Object.fromEntries(
          SECTION_NAMES.map((s) => [s, secs[s].map((r) => r.id).filter((x): x is string => Boolean(x))]),
        ) as Record<SectionName, string[]>,
      )
    }
    if (data.desiredStatus === 'published' || data.desiredStatus === 'archived' || data.desiredStatus === 'draft') {
      setDesiredStatus(data.desiredStatus)
    }
  }, [])

  const draftParam = searchParams.get('draft')

  // --- Initial load: who am I, then existing college or draft -------------
  useEffect(() => {
    let cancelled = false
    ;(async () => {
      setLoading(true)
      setLoadError(null)
      try {
        const token = await tokenOrThrow()
        try {
          const meRes = await discoveryAdminApi.me(token)
          if (!cancelled) setMe(meRes)
        } catch (e) {
          if (!cancelled) setMeError(errText(e))
        }
        if (routeId) {
          const full = await discoveryAdminApi.getCollegeFull(token, routeId)
          if (cancelled) return
          const secs = emptySections()
          for (const s of SECTION_NAMES) secs[s] = full[s]
          applyFull(full.college, secs)
        } else if (draftParam) {
          const draft = await discoveryAdminApi.getDraft(token, draftParam)
          if (cancelled) return
          setDraftId(draft.id)
          applyDraftData(draft.form_data ?? {})
          setNotice(`Draft loaded${draft.title ? `: “${draft.title}”` : ''}. Publishing will create the college and remove the draft.`)
        } else {
          try {
            const list = await discoveryAdminApi.listDrafts(token)
            if (!cancelled) setDrafts(list)
          } catch {
            // Draft list is a convenience; the form still works without it.
          }
        }
      } catch (e) {
        if (!cancelled) setLoadError(e)
      } finally {
        if (!cancelled) setLoading(false)
      }
    })()
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [routeId, draftParam])

  // --- Validation -----------------------------------------------------------
  const validateStep = useCallback(
    (s: number): string[] => {
      const errs: string[] = []
      if (s === 0) {
        if (!fields.name.trim()) errs.push('College name is required (step 1).')
        if (!fields.type) errs.push('College type is required (step 1).')
      }
      if (s === 1) {
        if (!fields.city.trim()) errs.push('City is required (step 2).')
        if (!fields.state.trim()) errs.push('State is required (step 2).')
        for (const [key, label] of [['email', 'Email'], ['admission_email', 'Admission email']] as const) {
          if (fields[key].trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(fields[key].trim())) {
            errs.push(`${label} does not look like a valid email address.`)
          }
        }
        const lat = fields.latitude.trim() === '' ? null : Number(fields.latitude)
        const lng = fields.longitude.trim() === '' ? null : Number(fields.longitude)
        if (lat !== null && (!Number.isFinite(lat) || lat < -90 || lat > 90)) errs.push('Latitude must be between -90 and 90.')
        if (lng !== null && (!Number.isFinite(lng) || lng < -180 || lng > 180)) errs.push('Longitude must be between -180 and 180.')
      }
      if (s === 2) {
        const yr = fields.established_year.trim() === '' ? null : Number(fields.established_year)
        if (yr !== null && (!Number.isInteger(yr) || yr < 1800 || yr > 2100)) errs.push('Established year must be between 1800 and 2100.')
        const rank = fields.nirf_rank.trim() === '' ? null : Number(fields.nirf_rank)
        if (rank !== null && (!Number.isInteger(rank) || rank < 1)) errs.push('NIRF rank must be a positive whole number.')
      }
      return errs
    },
    [fields],
  )

  const publishErrors = useMemo(
    () => [...validateStep(0), ...validateStep(1), ...validateStep(2)],
    [validateStep],
  )

  const goNext = () => {
    const errs = validateStep(step)
    if (errs.length > 0) {
      setErrors(errs)
      window.scrollTo({ top: 0, behavior: 'smooth' })
      return
    }
    setErrors([])
    setStep((s) => Math.min(s + 1, STEPS.length - 1))
    window.scrollTo({ top: 0, behavior: 'smooth' })
  }

  // --- Payloads -------------------------------------------------------------
  const collegePayload = useCallback((): CollegeInput => {
    const num = (v: string) => (v.trim() === '' ? null : Number(v))
    const txt = (v: string) => (v.trim() === '' ? null : v.trim())
    const body: CollegeInput = {
      name: fields.name.trim(),
      slug: txt(fields.slug),
      type: fields.type,
      stream: fields.stream.trim() ? [fields.stream.trim()] : [],
      description: txt(fields.description),
      campus_overview: txt(fields.about_overview),
      about_history: txt(fields.about_history),
      about_vision: txt(fields.about_vision),
      logo_url: txt(fields.logo_url),
      cover_url: txt(fields.cover_url),
      hostel_available: flags.hostel_available,
      address: txt(fields.address),
      city: fields.city.trim(),
      district: txt(fields.district),
      state: fields.state.trim(),
      latitude: num(fields.latitude),
      longitude: num(fields.longitude),
      map_url: txt(fields.map_url),
      website: txt(fields.website),
      phone: txt(fields.phone),
      email: txt(fields.email),
      admission_email: txt(fields.admission_email),
      admission_phone: txt(fields.admission_phone),
      affiliation: txt(fields.affiliation),
      established_year: num(fields.established_year),
      naac_grade: txt(fields.naac_grade),
      nirf_rank: num(fields.nirf_rank),
      ugc_recognized: flags.ugc_recognized,
      aicte_approved: flags.aicte_approved,
      verification_status: fields.verification_status,
      source_url: txt(fields.source_url),
      academic_year: txt(fields.academic_year),
    }
    // Participating (direct applications) is a super-admin decision.
    if (isSuper) body.participating = flags.participating
    return body
  }, [fields, flags, isSuper])

  // --- Drafts ---------------------------------------------------------------
  const saveDraft = async () => {
    setBusy('draft')
    setErrors([])
    setNotice(null)
    try {
      const token = await tokenOrThrow()
      const form_data: Record<string, unknown> = {
        college: fields,
        flags,
        desiredStatus,
        sections,
        college_id: collegeId,
      }
      const title = fields.name.trim() || 'Untitled college'
      const saved = draftId
        ? await discoveryAdminApi.updateDraft(token, draftId, { title, form_data })
        : await discoveryAdminApi.createDraft(token, { title, form_data })
      setDraftId(saved.id)
      setSearchParams({ draft: saved.id }, { replace: true })
      setNotice(`Draft saved${saved.updated_at ? ` at ${new Date(saved.updated_at).toLocaleTimeString()}` : ''}. You can close this page and resume from the draft link.`)
    } catch (e) {
      setErrors([`Could not save the draft: ${errText(e)}`])
    } finally {
      setBusy(null)
    }
  }

  const deleteDraftById = async (id: string) => {
    if (!window.confirm('Delete this draft? The college profile itself is not affected.')) return
    setBusy('draft-delete')
    try {
      const token = await tokenOrThrow()
      await discoveryAdminApi.deleteDraft(token, id)
      setDrafts((d) => d.filter((x) => x.id !== id))
      if (draftId === id) {
        setDraftId(null)
        setSearchParams({}, { replace: true })
      }
      setNotice('Draft deleted.')
    } catch (e) {
      setErrors([errText(e)])
    } finally {
      setBusy(null)
    }
  }

  // --- Section sync: PATCH existing, POST new, DELETE removed --------------
  const syncSections = async (token: string, id: string): Promise<string[]> => {
    const problems: string[] = []
    for (const section of SECTION_NAMES) {
      const defs =
        section === 'images'
          ? ([
              { key: 'image_url', label: 'Image URL' },
              { key: 'category', label: 'Category' },
              { key: 'caption', label: 'Caption' },
            ] as SectionFieldDef[])
          : SECTION_DEFS[section]
      if (!defs) continue
      const rows = sections[section].filter((r) => !isRowEmpty(r, defs))
      const keptIds = new Set(rows.map((r) => r.id).filter(Boolean) as string[])
      for (const row of rows) {
        try {
          const payload = cleanRow(row, defs)
          if (row.id) await discoveryAdminApi.updateSectionItem(token, id, section, row.id, payload)
          else await discoveryAdminApi.createSectionItem(token, id, section, payload)
        } catch (e) {
          problems.push(`${section}: a row could not be saved — ${errText(e)}`)
        }
      }
      for (const removedId of originalIds[section]) {
        if (!keptIds.has(removedId)) {
          try {
            await discoveryAdminApi.deleteSectionItem(token, id, section, removedId)
          } catch (e) {
            problems.push(`${section}: a removed row could not be deleted — ${errText(e)}`)
          }
        }
      }
    }
    return problems
  }

  const reloadFull = async (token: string, id: string) => {
    const full = await discoveryAdminApi.getCollegeFull(token, id)
    const secs = emptySections()
    for (const s of SECTION_NAMES) secs[s] = full[s]
    applyFull(full.college, secs)
  }

  // --- Publish / save --------------------------------------------------------
  // Mandatory approval: a normal save leaves the college as a draft /
  // Pending review (not public). Only the explicit super-admin
  // "Approve and Publish" action records approval — on create it sends
  // approve_and_publish: true; on edit it calls the review approve
  // endpoint after saving.
  const publish = async (approveAndPublish = false) => {
    if (publishErrors.length > 0) {
      setErrors(publishErrors)
      setStep(11)
      window.scrollTo({ top: 0, behavior: 'smooth' })
      return
    }
    if (
      approveAndPublish &&
      !window.confirm(
        'Approve and publish this college? This records your super-admin approval and makes the listing public in Explore and search immediately. Verify the details (and documents, for submissions) first.',
      )
    ) {
      return
    }
    const effectiveStatus = approveAndPublish ? 'published' : desiredStatus
    setBusy('publish')
    setErrors([])
    setNotice(null)
    const problems: string[] = []
    try {
      const token = await tokenOrThrow()
      const body = collegePayload()
      if (approveAndPublish && !collegeId) body.approve_and_publish = true
      let college: CollegeRecord
      if (collegeId) {
        college = await discoveryAdminApi.updateCollege(token, collegeId, body)
      } else {
        college = await discoveryAdminApi.createCollege(token, body)
      }
      const id = college.id
      const createdStatus = college.status ?? college.publication_status ?? null
      setSavedCollege(college)

      // Queued logo/cover uploads (only possible once the college exists).
      const brandPatch: CollegeInput = {}
      for (const item of pendingBrand) {
        try {
          const { publicUrl } = await uploadCollegeImage(
            token, id, item.file, item.field === 'logo_url' ? 'logo' : 'cover',
          )
          if (publicUrl) brandPatch[item.field] = publicUrl
          else problems.push(`${item.field === 'logo_url' ? 'Logo' : 'Cover'} uploaded, but the server returned no public URL, so it was not set on the profile.`)
        } catch (e) {
          problems.push(`${item.field === 'logo_url' ? 'Logo' : 'Cover'} upload failed — ${errText(e)}`)
        }
      }
      if (Object.keys(brandPatch).length > 0) {
        try {
          college = await discoveryAdminApi.updateCollege(token, id, brandPatch)
          setSavedCollege(college)
          setFields((f) => ({
            ...f,
            ...(brandPatch.logo_url ? { logo_url: String(brandPatch.logo_url) } : {}),
            ...(brandPatch.cover_url ? { cover_url: String(brandPatch.cover_url) } : {}),
          }))
        } catch (e) {
          problems.push(`Setting logo/cover URL failed — ${errText(e)}`)
        }
      }
      setPendingBrand([])

      problems.push(...(await syncSections(token, id)))

      // Queued gallery uploads.
      const stillPending: PendingImage[] = []
      for (const item of pendingImages) {
        try {
          await uploadCollegeImage(token, id, item.file, item.category, item.caption)
        } catch (e) {
          problems.push(`Image “${item.file.name}” could not be uploaded — ${errText(e)}`)
          stillPending.push(item)
        }
      }
      setPendingImages(stillPending)

      // Publication status.
      try {
        if (approveAndPublish && collegeId) {
          // Edit context: record approval through the review endpoint.
          if (['pending_review', 'info_requested', 'draft'].includes(currentStatus ?? '')) {
            await approvalApi.approveCollege(token, id)
          }
          // Already Approved (published): saving keeps it approved/public.
        } else if (approveAndPublish && !collegeId) {
          // Create context: approve_and_publish was sent with the create.
          if (createdStatus && createdStatus !== 'published') {
            problems.push(
              `College created, but the server returned status “${createdStatus}” instead of Approved — it is not public yet. Approve it from the review queue.`,
            )
          }
        } else if (!isSuper) {
          // Publish/unpublish/archive are super-admin only on the
          // server. A college admin's save never changes listing
          // status (an already-approved college stays approved); say
          // so instead of firing a request that would 403.
          if (desiredStatus === 'published' && currentStatus !== 'published') {
            problems.push(
              'Profile saved, but only a super admin can approve and publish this college — it stays private until approved in the review queue.',
            )
          } else if (desiredStatus === 'archived' && currentStatus !== 'archived') {
            problems.push('Profile saved, but only a super admin can archive this college.')
          }
        } else if (desiredStatus === 'published') {
          college = await discoveryAdminApi.publishCollege(token, id)
        } else if (desiredStatus === 'archived') {
          college = await discoveryAdminApi.archiveCollege(token, id)
        } else if (collegeId && currentStatus === 'published') {
          college = await discoveryAdminApi.unpublishCollege(token, id)
        }
        setSavedCollege(college)
        setCurrentStatus(college.status ?? college.publication_status ?? effectiveStatus)
        if (approveAndPublish) setDesiredStatus('published')
      } catch (e) {
        problems.push(
          approveAndPublish
            ? `College saved, but recording approval failed — ${errText(e)} It is not public until approved from the review queue.`
            : `College saved, but changing its status to “${desiredStatus}” failed — ${errText(e)}`,
        )
      }

      // Refresh row ids so a second save PATCHes instead of duplicating.
      try {
        await reloadFull(token, id)
      } catch {
        problems.push('Saved, but reloading the profile failed. Refresh the page before saving again to avoid duplicate rows.')
      }

      if (draftId && problems.length === 0) {
        try {
          await discoveryAdminApi.deleteDraft(token, draftId)
          setDraftId(null)
          setSearchParams({}, { replace: true })
        } catch {
          // Draft cleanup is best-effort; the college is published either way.
        }
      }

      if (problems.length > 0) {
        setErrors(problems)
        setNotice(`“${college.name}” was saved, but some parts need attention (below). Fix them and save again — already-saved rows will be updated, not duplicated.`)
      } else {
        setNotice(
          approveAndPublish
            ? collegeId && currentStatus === 'published'
              ? `“${college.name}” saved — it remains Approved and published${college.slug ? ` at /colleges/${college.slug}` : ''}.`
              : `“${college.name}” is Approved and published${college.slug ? ` at /colleges/${college.slug}` : ''} — your approval is recorded in its approval history.`
            : effectiveStatus === 'published'
              ? `“${college.name}” is published${college.slug ? ` at /colleges/${college.slug}` : ''}.`
              : effectiveStatus === 'archived'
                ? `“${college.name}” is archived and hidden from students.`
                : `“${college.name}” saved as a draft profile (not visible to students until approved in the review queue).`,
        )
      }
      if (!routeId) navigate(`/admin/colleges/${id}/edit`, { replace: true })
      window.scrollTo({ top: 0, behavior: 'smooth' })
    } catch (e) {
      setErrors([errText(e)])
      window.scrollTo({ top: 0, behavior: 'smooth' })
    } finally {
      setBusy(null)
    }
  }

  // --- Quick status actions + delete (existing college) ---------------------
  const quickAction = async (action: 'publish' | 'unpublish' | 'archive') => {
    if (!collegeId) return
    if (action === 'archive' && !window.confirm('Archive this college? It will be hidden from students until republished.')) return
    setBusy(action)
    setErrors([])
    try {
      const token = await tokenOrThrow()
      const fn =
        action === 'publish'
          ? discoveryAdminApi.publishCollege
          : action === 'unpublish'
            ? discoveryAdminApi.unpublishCollege
            : discoveryAdminApi.archiveCollege
      const college = await fn(token, collegeId)
      setSavedCollege(college)
      const status = college.status ?? college.publication_status ?? action
      setCurrentStatus(status)
      if (status === 'published' || status === 'archived') setDesiredStatus(status)
      else setDesiredStatus('draft')
      setNotice(
        action === 'publish'
          ? 'College published — students can now see this profile.'
          : action === 'unpublish'
            ? 'College unpublished — hidden from students, data kept.'
            : 'College archived — hidden from students, data kept.',
      )
    } catch (e) {
      setErrors([errText(e)])
    } finally {
      setBusy(null)
    }
  }

  const deleteCollege = async () => {
    if (!collegeId) return
    const name = fields.name.trim() || 'this college'
    if (!window.confirm(`Permanently delete “${name}” and all its profile sections? This cannot be undone. Archiving is usually safer.`)) return
    setBusy('delete')
    try {
      const token = await tokenOrThrow()
      await discoveryAdminApi.deleteCollege(token, collegeId)
      navigate('/admin', { replace: true })
    } catch (e) {
      setErrors([errText(e)])
      setBusy(null)
    }
  }

  // --- Images ---------------------------------------------------------------
  const onGalleryFiles = async (files: FileList | null) => {
    if (!files || files.length === 0) return
    const picked = Array.from(files)
    if (!collegeId) {
      // No college yet: queue locally, upload during publish.
      setPendingImages((prev) => [
        ...prev,
        ...picked.map((file) => ({
          key: `${file.name}-${file.size}-${Date.now()}-${Math.random()}`,
          file,
          preview: URL.createObjectURL(file),
          category: 'main_campus',
          caption: '',
        })),
      ])
      setNotice('Images queued — they will upload when you publish (the college must exist first). Set a category and caption for each below.')
      return
    }
    setBusy('upload')
    setErrors([])
    const problems: string[] = []
    try {
      const token = await tokenOrThrow()
      for (const file of picked) {
        try {
          const { row } = await uploadCollegeImage(token, collegeId, file, 'main_campus')
          setSections((s) => ({ ...s, images: [...s.images, row] }))
          if (row.id) {
            setOriginalIds((o) => ({ ...o, images: [...o.images, row.id as string] }))
          }
        } catch (e) {
          problems.push(`“${file.name}”: ${errText(e)}`)
        }
      }
      if (problems.length === 0) setNotice(`${picked.length} image${picked.length === 1 ? '' : 's'} uploaded. Add captions below, then save.`)
      else setErrors(problems)
    } catch (e) {
      setErrors([errText(e)])
    } finally {
      setBusy(null)
    }
  }

  const onBrandFile = async (file: File | null) => {
    if (!file) return
    const target = brandTargetRef.current
    if (!collegeId) {
      setPendingBrand((prev) => [
        ...prev.filter((p) => p.field !== target),
        { field: target, file, preview: URL.createObjectURL(file) },
      ])
      setNotice(`${target === 'logo_url' ? 'Logo' : 'Cover'} queued — it will upload when you publish.`)
      return
    }
    setBusy('upload')
    setErrors([])
    try {
      const token = await tokenOrThrow()
      const { publicUrl } = await uploadCollegeImage(token, collegeId, file, 'brand')
      if (publicUrl) {
        setFields((f) => ({ ...f, [target]: publicUrl }))
        setNotice(`${target === 'logo_url' ? 'Logo' : 'Cover'} uploaded. Save the profile to keep it.`)
      } else {
        setErrors(['The file uploaded but the server returned no public URL, so it could not be set. Paste an image URL instead.'])
      }
    } catch (e) {
      setErrors([errText(e)])
    } finally {
      setBusy(null)
    }
  }

  const addImageByUrl = () => {
    if (!newImage.url.trim()) {
      setErrors(['Paste an image URL first.'])
      return
    }
    setErrors([])
    setSections((s) => ({
      ...s,
      images: [
        ...s.images,
        {
          _clientKey: `img-${Date.now()}`,
          image_url: newImage.url.trim(),
          category: newImage.category,
          caption: newImage.caption.trim(),
        },
      ],
    }))
    setNewImage({ url: '', category: 'main_campus', caption: '' })
  }

  const sectionCounts = useMemo(() => {
    const counts = {} as Record<SectionName, number>
    for (const s of SECTION_NAMES) {
      const defs = SECTION_DEFS[s]
      counts[s] = defs
        ? sections[s].filter((r) => !isRowEmpty(r, defs)).length
        : sections[s].filter((r) => str(r.image_url).trim() !== '').length
    }
    return counts
  }, [sections])

  // --- Render ---------------------------------------------------------------
  if (loading) {
    return (
      <div className="container-x py-8" aria-busy="true">
        <LoadingSkeleton lines={6} />
      </div>
    )
  }

  if (loadError) {
    return (
      <div className="container-x py-8">
        <ErrorState
          error={loadError}
          title={routeId ? 'Could not load this college' : 'Could not load the college form'}
          onRetry={() => window.location.reload()}
        />
        <p className="mt-4 text-sm">
          <Link to="/admin" className="font-medium text-royal hover:underline">← Back to super admin</Link>
        </p>
      </div>
    )
  }

  // Creating colleges is super-admin only; college admins edit their own.
  if (me && !isSuper && !routeId) {
    return (
      <div className="container-x py-8">
        <Card>
          <CardHeader
            title="Add a college"
            subtitle="Creating new college profiles is limited to super admins."
          />
          <CardContent>
            <div className="flex gap-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
              <ShieldAlert className="mt-0.5 h-5 w-5 shrink-0" aria-hidden />
              <p>
                Your account is not a super admin, so you cannot create a new college.
                {me.collegeIds.length > 0
                  ? ' You can edit the profile of the college(s) you administer:'
                  : ' If you administer a college, ask a super admin to link your account to it.'}
              </p>
            </div>
            {me.collegeIds.length > 0 && (
              <div className="mt-4 flex flex-wrap gap-2">
                {me.collegeIds.map((cid) => (
                  <Link key={cid} to={`/admin/colleges/${cid}/edit`} className="btn-primary">
                    <Building2 className="h-4 w-4" aria-hidden /> Edit my college profile
                  </Link>
                ))}
              </div>
            )}
          </CardContent>
        </Card>
      </div>
    )
  }

  if (me && !isSuper && routeId && !me.collegeIds.includes(routeId)) {
    return (
      <div className="container-x py-8">
        <Card>
          <CardHeader title="No access to this college" />
          <CardContent>
            <div className="flex gap-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
              <ShieldAlert className="mt-0.5 h-5 w-5 shrink-0" aria-hidden />
              <p>
                Your account is not listed as an admin for this college, so its profile cannot be
                edited here. Ask a super admin to grant access.
              </p>
            </div>
            {me.collegeIds.length > 0 && (
              <div className="mt-4 flex flex-wrap gap-2">
                {me.collegeIds.map((cid) => (
                  <Link key={cid} to={`/admin/colleges/${cid}/edit`} className="btn-primary">
                    <Building2 className="h-4 w-4" aria-hidden /> Edit my college profile
                  </Link>
                ))}
              </div>
            )}
          </CardContent>
        </Card>
      </div>
    )
  }

  const title = routeId || collegeId ? `Edit college${fields.name ? ` — ${fields.name}` : ''}` : 'Add a college'

  return (
    <div className="container-x py-8">
      <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-start sm:justify-between">
        <div className="min-w-0">
          <p className="text-xs font-semibold uppercase tracking-wider text-royal">Discovery admin</p>
          <h1 className="mt-1 break-words text-2xl font-bold tracking-tight text-slate-900">{title}</h1>
          <p className="mt-1 max-w-2xl text-sm text-slate-600">
            Twelve short steps. Only name, city and state are required to publish — everything else
            can be added later. Never enter figures you cannot source; leave them blank instead.
          </p>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            {currentStatus && <CollegeStatusPill status={currentStatus} />}
            {draftId && <Badge tone="blue">editing a saved draft</Badge>}
            {savedCollege?.slug && desiredStatus === 'published' && (
              <Link to={`/colleges/${savedCollege.slug}`} className="text-sm font-medium text-royal hover:underline">
                View public profile →
              </Link>
            )}
          </div>
        </div>
        <div className="flex w-full flex-wrap gap-2 sm:w-auto [&>*]:flex-1 sm:[&>*]:flex-none">
          <Button variant="outline" onClick={saveDraft} disabled={busy !== null}>
            {busy === 'draft' ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <Save className="h-4 w-4" aria-hidden />}
            Save draft
          </Button>
          <Button variant="outline" onClick={() => publish()} disabled={busy !== null}>
            {busy === 'publish' ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <Check className="h-4 w-4" aria-hidden />}
            {desiredStatus === 'published' ? 'Save & publish' : 'Save profile'}
          </Button>
          {isSuper &&
            (!collegeId ||
              ['pending_review', 'info_requested', 'draft', 'published'].includes(currentStatus ?? '')) && (
              <Button onClick={() => publish(true)} disabled={busy !== null}>
                {busy === 'publish' ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <CheckCircle2 className="h-4 w-4" aria-hidden />}
                Approve and Publish
              </Button>
            )}
        </div>
      </div>
      {isSuper && (
        <p className="mt-2 max-w-2xl text-xs text-muted">
          Approval is mandatory: a normal save keeps the college private (Draft / Pending review).
          “Approve and Publish” is the explicit super-admin decision that records approval and
          makes the listing public.
          {collegeId && (currentStatus === 'suspended' || currentStatus === 'rejected') && (
            <>
              {' '}This college is {currentStatus} — reinstate it from the{' '}
              <Link to={`/admin/review/${collegeId}`} className="font-medium text-royal hover:underline">
                review workspace
              </Link>{' '}
              instead.
            </>
          )}
        </p>
      )}

      {meError && (
        <div className="mt-4 flex gap-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900" role="alert">
          <TriangleAlert className="mt-0.5 h-5 w-5 shrink-0" aria-hidden />
          <p>Could not verify your admin rights ({meError}). You can fill the form, but saving may fail until the backend is reachable.</p>
        </div>
      )}
      {notice && (
        <div className="mt-4 rounded-xl border border-green-200 bg-green-50 px-4 py-3 text-sm text-green-900" role="status">
          {notice}
        </div>
      )}
      {errors.length > 0 && (
        <div className="mt-4 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-900" role="alert">
          <p className="font-semibold">Please fix the following:</p>
          <ul className="mt-1 list-inside list-disc space-y-0.5 break-words">
            {errors.map((e, i) => (
              <li key={i}>{e}</li>
            ))}
          </ul>
        </div>
      )}

      {!routeId && !draftId && drafts.length > 0 && (
        <Card className="mt-6">
          <CardHeader title="Resume a draft" subtitle="Drafts you saved earlier. Publishing a draft creates the college and removes the draft." />
          <CardContent>
            <ul className="divide-y divide-slate-100">
              {drafts.map((d) => (
                <li key={d.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
                  <div className="min-w-0 flex-1 basis-full sm:basis-auto">
                    <p className="break-words text-sm font-semibold text-ink">{d.title || 'Untitled college'}</p>
                    <p className="text-xs text-muted">
                      {d.updated_at ? `Last saved ${new Date(d.updated_at).toLocaleString()}` : 'Saved draft'}
                    </p>
                  </div>
                  <div className="flex w-full flex-wrap gap-2 sm:w-auto">
                    <Link to={`/admin/colleges/new?draft=${d.id}`} className="btn-secondary flex-1 sm:flex-none">
                      Continue editing
                    </Link>
                    <Button variant="ghost" size="sm" className="flex-1 text-danger hover:bg-red-50 sm:flex-none" disabled={busy !== null} onClick={() => deleteDraftById(d.id)}>
                      <Trash2 className="h-4 w-4" aria-hidden /> Delete
                    </Button>
                  </div>
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      )}

      {/* Progress */}
      <div className="mt-6" aria-label={`Step ${step + 1} of ${STEPS.length}: ${STEPS[step]}`}>
        <div className="flex items-center justify-between gap-3 text-xs font-medium text-muted">
          <span className="min-w-0 break-words">Step {step + 1} of {STEPS.length} — {STEPS[step]}</span>
          <span className="shrink-0">{Math.round(((step + 1) / STEPS.length) * 100)}%</span>
        </div>
        <div className="mt-1.5 h-2 overflow-hidden rounded-full bg-slate-200">
          <div
            className="h-full rounded-full bg-[#1E2A78] transition-all"
            style={{ width: `${((step + 1) / STEPS.length) * 100}%` }}
          />
        </div>
        <ol className="mt-3 flex flex-wrap gap-1.5">
          {STEPS.map((label, i) => {
            const stepErrs = i < 3 ? validateStep(i) : []
            return (
              <li key={label}>
                <button
                  type="button"
                  onClick={() => { setErrors([]); setStep(i) }}
                  aria-current={i === step ? 'step' : undefined}
                  className={`inline-flex min-h-10 items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-medium transition sm:min-h-0 ${
                    i === step
                      ? 'bg-[#1E2A78] text-white'
                      : 'border border-slate-300 bg-white text-slate-700 hover:border-navy hover:text-navy'
                  }`}
                >
                  <span className={`flex h-4 w-4 items-center justify-center rounded-full text-[10px] ${i === step ? 'bg-white/25' : 'bg-slate-100'}`}>
                    {i < step && stepErrs.length === 0 ? <Check className="h-3 w-3" aria-hidden /> : i + 1}
                  </span>
                  {label}
                  {stepErrs.length > 0 && i !== step && (
                    <TriangleAlert className="h-3.5 w-3.5 text-amber-600" aria-label="needs attention" />
                  )}
                </button>
              </li>
            )
          })}
        </ol>
      </div>

      <Card className="mt-4">
        <CardContent className="py-4 sm:py-6">
          {step === 0 && (
            <div className="space-y-6">
              <div className="grid gap-4 sm:grid-cols-6">
                <Field label="College name *" className="sm:col-span-4">
                  <Input value={fields.name} onChange={set('name')} placeholder="e.g. KL University" />
                </Field>
                <Field label="URL slug" hint="Leave blank to auto-generate from the name." className="sm:col-span-2">
                  <Input value={fields.slug} onChange={set('slug')} placeholder="kl-university" />
                </Field>
                <Field label="Type *" className="sm:col-span-2">
                  <Select value={fields.type} onChange={set('type')}>
                    <option value="government">Government</option>
                    <option value="private">Private</option>
                    <option value="deemed">Deemed university</option>
                    <option value="autonomous">Autonomous</option>
                  </Select>
                </Field>
                <Field label="Stream" className="sm:col-span-2">
                  <Select value={fields.stream} onChange={set('stream')}>
                    <option value="">Select…</option>
                    {['Engineering', 'Medical', 'Management', 'Arts & Science', 'Law', 'Pharmacy', 'Design', 'Agriculture', 'Other'].map((v) => (
                      <option key={v} value={v.toLowerCase().replace(/[^a-z]+/g, '_')}>{v}</option>
                    ))}
                  </Select>
                </Field>
                <Field label="Publication status" hint="Applied when you save normally. Draft/Pending review/archived profiles are hidden from students — only Approved colleges are public. Super admins record approval with “Approve and Publish”." className="sm:col-span-2">
                  <Select value={desiredStatus} onChange={(e) => setDesiredStatus(e.target.value as typeof desiredStatus)}>
                    <option value="draft">Draft (hidden)</option>
                    <option value="published">Published (visible)</option>
                    <option value="archived">Archived (hidden)</option>
                  </Select>
                </Field>
                <Field label="Short description" hint="One or two lines shown on college cards." className="sm:col-span-6">
                  <Textarea rows={2} value={fields.description} onChange={set('description')} placeholder="A private deemed university in Vijayawada known for…" />
                </Field>
              </div>

              <div className="grid gap-4 sm:grid-cols-2">
                {(['logo_url', 'cover_url'] as const).map((key) => {
                  const queued = pendingBrand.find((p) => p.field === key)
                  const preview = queued?.preview || fields[key]
                  return (
                    <div key={key} className="rounded-2xl border border-slate-200 p-4">
                      <p className="text-sm font-semibold text-ink">{key === 'logo_url' ? 'Logo' : 'Cover image'}</p>
                      {preview ? (
                        <img src={preview} alt="" className="mt-2 h-28 w-full rounded-xl object-cover" />
                      ) : (
                        <div className="mt-2 flex h-28 items-center justify-center rounded-xl bg-slate-50 text-sm text-muted">
                          No image yet
                        </div>
                      )}
                      <div className="mt-3 flex flex-col gap-2 sm:flex-row">
                        <Input className="min-w-0" value={fields[key]} onChange={set(key)} placeholder="Paste image URL…" aria-label={`${key === 'logo_url' ? 'Logo' : 'Cover'} URL`} />
                        <Button
                          variant="outline"
                          className="w-full shrink-0 sm:w-auto"
                          disabled={busy !== null}
                          onClick={() => { brandTargetRef.current = key; brandInputRef.current?.click() }}
                        >
                          <Upload className="h-4 w-4" aria-hidden /> Upload
                        </Button>
                      </div>
                      {queued && <p className="mt-1 text-xs text-amber-700">Queued — uploads on publish.</p>}
                    </div>
                  )
                })}
              </div>
              <input
                ref={brandInputRef}
                type="file"
                accept="image/*"
                className="hidden"
                aria-label="Upload logo or cover image"
                onChange={(e) => { void onBrandFile(e.target.files?.[0] ?? null); e.target.value = '' }}
              />

              <div className="grid gap-4 sm:grid-cols-2">
                <label className="flex items-start gap-2 text-sm text-ink">
                  <input type="checkbox" className="mt-0.5 h-4 w-4 accent-[#1E2A78]" checked={flags.hostel_available} onChange={setFlag('hostel_available')} />
                  <span>Hostel available on campus</span>
                </label>
                <label className={`flex items-start gap-2 text-sm ${isSuper ? 'text-ink' : 'text-muted'}`}>
                  <input
                    type="checkbox"
                    className="mt-0.5 h-4 w-4 accent-[#1E2A78]"
                    checked={flags.participating}
                    onChange={setFlag('participating')}
                    disabled={!isSuper}
                  />
                  <span>
                    Participating institution — students can apply directly on College360.
                    {!isSuper && ' Only a super admin can change this; non-participating colleges link to their official admission portal.'}
                  </span>
                </label>
              </div>

              <div className="space-y-4">
                <div>
                  <h3 className="text-base font-semibold tracking-tight text-slate-900">About this college</h3>
                  <p className="mt-0.5 text-sm text-slate-600">
                    Plain text with paragraphs: leave a blank line between paragraphs. Avoid pasting
                    marketing claims you cannot source.
                  </p>
                </div>
                <Field label="Overview">
                  <Textarea rows={5} value={fields.about_overview} onChange={set('about_overview')} placeholder={'First paragraph…\n\nSecond paragraph…'} />
                </Field>
                <div className="grid gap-4 sm:grid-cols-2">
                  <Field label="History">
                    <Textarea rows={4} value={fields.about_history} onChange={set('about_history')} placeholder="Founded in… by…" />
                  </Field>
                  <Field label="Vision & mission">
                    <Textarea rows={4} value={fields.about_vision} onChange={set('about_vision')} placeholder="The institution aims to…" />
                  </Field>
                </div>
              </div>
            </div>
          )}

          {step === 1 && (
            <div className="grid gap-4 sm:grid-cols-6">
              <Field label="Full address" className="sm:col-span-6">
                <Textarea rows={2} value={fields.address} onChange={set('address')} placeholder="Street, area, landmark, PIN code" />
              </Field>
              <Field label="City *" className="sm:col-span-2">
                <Input value={fields.city} onChange={set('city')} placeholder="Vijayawada" />
              </Field>
              <Field label="District" className="sm:col-span-2">
                <Input value={fields.district} onChange={set('district')} placeholder="NTR" />
              </Field>
              <Field label="State *" className="sm:col-span-2">
                <OptionSelect value={fields.state} onChange={(v) => setFields((f) => ({ ...f, state: v }))} options={STATE_OPTIONS} placeholder="Select state" />
              </Field>
              <Field label="Latitude" hint="From Google Maps: right-click the campus pin." className="sm:col-span-2">
                <Input type="number" step="any" value={fields.latitude} onChange={set('latitude')} placeholder="16.4419" />
              </Field>
              <Field label="Longitude" className="sm:col-span-2">
                <Input type="number" step="any" value={fields.longitude} onChange={set('longitude')} placeholder="80.6225" />
              </Field>
              <Field label="Map URL" className="sm:col-span-2">
                <Input type="url" value={fields.map_url} onChange={set('map_url')} placeholder="https://maps.google.com/…" />
              </Field>
              <Field label="Official website" className="sm:col-span-3">
                <Input type="url" value={fields.website} onChange={set('website')} placeholder="https://…" />
              </Field>
              <Field label="Phone" className="sm:col-span-3">
                <Input value={fields.phone} onChange={set('phone')} placeholder="+91 …" />
              </Field>
              <Field label="General email" className="sm:col-span-3">
                <Input type="email" value={fields.email} onChange={set('email')} placeholder="info@college.edu" />
              </Field>
              <Field label="Admission contact name" className="sm:col-span-3">
                <Input value={fields.admission_contact_name} onChange={set('admission_contact_name')} placeholder="Admissions office / person" />
              </Field>
              <Field label="Admission email" className="sm:col-span-3">
                <Input type="email" value={fields.admission_email} onChange={set('admission_email')} placeholder="admissions@college.edu" />
              </Field>
              <Field label="Admission phone" className="sm:col-span-3">
                <Input value={fields.admission_phone} onChange={set('admission_phone')} placeholder="+91 …" />
              </Field>
            </div>
          )}

          {step === 2 && (
            <div className="space-y-8">
              <div className="grid gap-4 sm:grid-cols-6">
                <Field label="Affiliation" className="sm:col-span-3">
                  <Input value={fields.affiliation} onChange={set('affiliation')} placeholder="Affiliating university / board" />
                </Field>
                <Field label="Established year" className="sm:col-span-3">
                  <Input type="number" min={1800} max={2100} value={fields.established_year} onChange={set('established_year')} placeholder="1980" />
                </Field>
                <Field label="NAAC grade" className="sm:col-span-2">
                  <Select value={fields.naac_grade} onChange={set('naac_grade')}>
                    <option value="">Not entered</option>
                    {['A++', 'A+', 'A', 'B++', 'B+', 'B', 'C'].map((g) => (
                      <option key={g} value={g}>{g}</option>
                    ))}
                  </Select>
                </Field>
                <Field label="NIRF rank" hint="Leave blank if unranked — never guess." className="sm:col-span-2">
                  <Input type="number" min={1} value={fields.nirf_rank} onChange={set('nirf_rank')} placeholder="e.g. 42" />
                </Field>
                <div className="flex flex-col justify-end gap-2 sm:col-span-2">
                  <label className="flex items-center gap-2 text-sm text-ink">
                    <input type="checkbox" className="h-4 w-4 accent-[#1E2A78]" checked={flags.ugc_recognized} onChange={setFlag('ugc_recognized')} />
                    UGC recognised
                  </label>
                  <label className="flex items-center gap-2 text-sm text-ink">
                    <input type="checkbox" className="h-4 w-4 accent-[#1E2A78]" checked={flags.aicte_approved} onChange={setFlag('aicte_approved')} />
                    AICTE approved
                  </label>
                </div>
                <Field label="Verification label" hint="How trustworthy is this profile's data?" className="sm:col-span-2">
                  <Select value={fields.verification_status} onChange={set('verification_status')}>
                    <option value="officially_verified">Officially verified</option>
                    <option value="independently_corroborated">Independently corroborated</option>
                    <option value="college_reported">College reported</option>
                    <option value="student_reported">Student reported</option>
                    <option value="pending_verification">Pending verification</option>
                    <option value="outdated">Outdated</option>
                    <option value="demo">Demo data</option>
                  </Select>
                </Field>
                <Field label="Source URL" className="sm:col-span-2">
                  <Input type="url" value={fields.source_url} onChange={set('source_url')} placeholder="https://…" />
                </Field>
                <Field label="Academic year of data" className="sm:col-span-2">
                  <OptionSelect value={fields.academic_year} onChange={(v) => setFields((f) => ({ ...f, academic_year: v }))} options={['2023-24', '2024-25', '2025-26', '2026-27', '2027-28']} placeholder="Select academic year" />
                </Field>
              </div>
              <SectionRowsEditor
                title="Rankings"
                description="One row per ranking (NIRF, QS, THE…) with its source."
                rows={sections.rankings}
                fields={RANKING_FIELDS}
                onChange={setSection('rankings')}
                addLabel="Add ranking"
                titleKey="ranking_body"
              />
              <SectionRowsEditor
                title="Accreditations"
                rows={sections.accreditations}
                fields={ACCREDITATION_FIELDS}
                onChange={setSection('accreditations')}
                addLabel="Add accreditation"
                titleKey="body"
              />
              <SectionRowsEditor
                title="Verification records"
                description="What was checked, against which source, for which academic year."
                rows={sections.verification}
                fields={VERIFICATION_FIELDS}
                onChange={setSection('verification')}
                addLabel="Add verification record"
                titleKey="label"
              />
            </div>
          )}

          {step === 3 && (
            <SectionRowsEditor
              title="Courses offered"
              description="One row per course/specialization. Fees here are the headline annual fee; the detailed breakdown goes in step 6."
              rows={sections.courses}
              fields={COURSE_FIELDS}
              onChange={setSection('courses')}
              addLabel="Add course"
              titleKey="course_name"
            />
          )}
          {step === 4 && (
            <SectionRowsEditor
              title="Admissions"
              description="Admission cycles, eligibility and the official application link. Non-participating colleges send students to that link."
              rows={sections.admissions}
              fields={ADMISSION_FIELDS}
              onChange={setSection('admissions')}
              addLabel="Add admission cycle"
              titleKey="title"
            />
          )}
          {step === 5 && (
            <SectionRowsEditor
              title="Fee breakdown"
              description="One row per fee head (tuition, hostel, mess, exam…). Use only published fee figures."
              rows={sections.fees}
              fields={FEE_FIELDS}
              onChange={setSection('fees')}
              addLabel="Add fee head"
              titleKey="course_name"
            />
          )}
          {step === 6 && (
            <SectionRowsEditor
              title="Placements"
              description="One row per academic year, from the official placement report only. Charts on the public profile are drawn from these rows — blank years simply do not appear."
              rows={sections.placements}
              fields={PLACEMENT_FIELDS}
              onChange={setSection('placements')}
              addLabel="Add placement year"
              titleKey="academic_year"
            />
          )}
          {step === 7 && (
            <SectionRowsEditor
              title="Infrastructure & facilities"
              rows={sections.facilities}
              fields={FACILITY_FIELDS}
              onChange={setSection('facilities')}
              addLabel="Add facility"
              titleKey="name"
            />
          )}

          {step === 8 && (
            <div className="space-y-6">
              <div>
                <h3 className="text-base font-semibold tracking-tight text-slate-900">Campus images</h3>
                <p className="mt-0.5 max-w-2xl text-sm text-slate-600">
                  Upload real campus photos or paste image URLs. Only use photos you have the right
                  to publish — no stock photos presented as this campus.
                  {!collegeId && ' Uploads are queued and sent when you publish, because the college must exist first.'}
                </p>
              </div>

              <div className="flex flex-wrap gap-2">
                <Button variant="outline" disabled={busy !== null} onClick={() => fileInputRef.current?.click()}>
                  {busy === 'upload' ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <ImagePlus className="h-4 w-4" aria-hidden />}
                  Upload images
                </Button>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/*"
                  multiple
                  className="hidden"
                  aria-label="Upload campus images"
                  onChange={(e) => { void onGalleryFiles(e.target.files); e.target.value = '' }}
                />
              </div>

              <div className="grid gap-3 rounded-2xl border border-slate-200 p-4 sm:grid-cols-6">
                <Field label="Or paste an image URL" className="sm:col-span-3">
                  <Input type="url" value={newImage.url} onChange={(e) => setNewImage((n) => ({ ...n, url: e.target.value }))} placeholder="https://…" />
                </Field>
                <Field label="Category" className="sm:col-span-1">
                  <Select value={newImage.category} onChange={(e) => setNewImage((n) => ({ ...n, category: e.target.value }))}>
                    {IMAGE_CATEGORIES.map((c) => (
                      <option key={c} value={c}>{c}</option>
                    ))}
                  </Select>
                </Field>
                <Field label="Caption" className="sm:col-span-2">
                  <Input value={newImage.caption} onChange={(e) => setNewImage((n) => ({ ...n, caption: e.target.value }))} placeholder="Main academic block" />
                </Field>
                <div className="sm:col-span-6">
                  <Button variant="secondary" size="sm" onClick={addImageByUrl}>Add image from URL</Button>
                </div>
              </div>

              {pendingImages.length > 0 && (
                <div>
                  <h4 className="text-sm font-semibold text-ink">Queued for upload on publish ({pendingImages.length})</h4>
                  <div className="mt-2 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                    {pendingImages.map((item) => (
                      <div key={item.key} className="overflow-hidden rounded-2xl border border-amber-200 bg-white">
                        <img src={item.preview} alt="" className="h-36 w-full object-cover" />
                        <div className="space-y-2 p-3">
                          <p className="truncate text-xs text-muted">{item.file.name}</p>
                          <Select
                            value={item.category}
                            aria-label="Image category"
                            onChange={(e) =>
                              setPendingImages((prev) => prev.map((p) => (p.key === item.key ? { ...p, category: e.target.value } : p)))
                            }
                          >
                            {IMAGE_CATEGORIES.map((c) => (
                              <option key={c} value={c}>{c}</option>
                            ))}
                          </Select>
                          <Input
                            value={item.caption}
                            placeholder="Caption"
                            aria-label="Image caption"
                            onChange={(e) =>
                              setPendingImages((prev) => prev.map((p) => (p.key === item.key ? { ...p, caption: e.target.value } : p)))
                            }
                          />
                          <Button
                            variant="ghost"
                            size="sm"
                            className="text-danger hover:bg-red-50"
                            onClick={() => setPendingImages((prev) => prev.filter((p) => p.key !== item.key))}
                          >
                            <Trash2 className="h-4 w-4" aria-hidden /> Remove
                          </Button>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {sections.images.length === 0 && pendingImages.length === 0 ? (
                <p className="rounded-xl border border-dashed border-slate-300 bg-slate-50 px-4 py-5 text-sm text-slate-600">
                  No images yet. The gallery on the public profile stays empty until real photos are added.
                </p>
              ) : sections.images.length > 0 ? (
                <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                  {sections.images.map((img, i) => (
                    <div key={img.id ?? `img-${i}`} className="overflow-hidden rounded-2xl border border-slate-200 bg-white">
                      {str(img.image_url) ? (
                        <img src={str(img.image_url)} alt={str(img.caption)} className="h-36 w-full object-cover" loading="lazy" />
                      ) : (
                        <div className="flex h-36 items-center justify-center bg-slate-50 text-sm text-muted">No preview</div>
                      )}
                      <div className="space-y-2 p-3">
                        <Select
                          value={str(img.category) || 'main_campus'}
                          aria-label="Image category"
                          onChange={(e) =>
                            setSections((s) => ({
                              ...s,
                              images: s.images.map((r, j) => (j === i ? { ...r, category: e.target.value } : r)),
                            }))
                          }
                        >
                          {IMAGE_CATEGORIES.map((c) => (
                            <option key={c} value={c}>{c}</option>
                          ))}
                          {str(img.category) && !IMAGE_CATEGORIES.includes(str(img.category) as (typeof IMAGE_CATEGORIES)[number]) && (
                            <option value={str(img.category)}>{str(img.category)}</option>
                          )}
                        </Select>
                        <Input
                          value={str(img.caption)}
                          placeholder="Caption"
                          aria-label="Image caption"
                          onChange={(e) =>
                            setSections((s) => ({
                              ...s,
                              images: s.images.map((r, j) => (j === i ? { ...r, caption: e.target.value } : r)),
                            }))
                          }
                        />
                        <Button
                          variant="ghost"
                          size="sm"
                          className="text-danger hover:bg-red-50"
                          onClick={() =>
                            setSections((s) => ({ ...s, images: s.images.filter((_, j) => j !== i) }))
                          }
                        >
                          <Trash2 className="h-4 w-4" aria-hidden /> Delete image
                        </Button>
                      </div>
                    </div>
                  ))}
                </div>
              ) : null}
            </div>
          )}

          {step === 9 && (
            <SectionRowsEditor
              title="Faculty"
              description="Key faculty members. Photo URL is optional — leave blank rather than using a placeholder face."
              rows={sections.faculty}
              fields={FACULTY_FIELDS}
              onChange={setSection('faculty')}
              addLabel="Add faculty member"
              titleKey="name"
            />
          )}

          {step === 10 && (
            <div className="space-y-8">
              <SectionRowsEditor
                title="Official links"
                description="Website, admission portal, brochure and other official pages."
                rows={sections.links}
                fields={LINK_FIELDS}
                onChange={setSection('links')}
                addLabel="Add link"
                titleKey="label"
              />
              <SectionRowsEditor
                title="Nearby places"
                description="Transport, hospitals, markets and other useful places near campus, with honest distances."
                rows={sections.nearby}
                fields={NEARBY_FIELDS}
                onChange={setSection('nearby')}
                addLabel="Add nearby place"
                titleKey="name"
              />
              <SectionRowsEditor
                title="Documents"
                description="Public documents such as accreditation certificates and fee-structure PDFs."
                rows={sections.documents}
                fields={DOCUMENT_FIELDS}
                onChange={setSection('documents')}
                addLabel="Add document"
                titleKey="title"
              />
            </div>
          )}

          {step === 11 && (
            <div className="space-y-6">
              <div className="overflow-hidden rounded-2xl border border-slate-200">
                {fields.cover_url && <img src={fields.cover_url} alt="" className="h-40 w-full object-cover" />}
                <div className="flex items-start gap-3 p-4 sm:gap-4 sm:p-5">
                  {fields.logo_url && <img src={fields.logo_url} alt="" className="h-14 w-14 shrink-0 rounded-xl object-cover sm:h-16 sm:w-16" />}
                  <div className="min-w-0">
                    <h3 className="break-words text-xl font-bold tracking-tight text-slate-900">{fields.name || 'Unnamed college'}</h3>
                    <p className="text-sm text-slate-600">
                      {[fields.city, fields.state].filter(Boolean).join(', ') || 'City, state not entered'}
                      {fields.type ? ` · ${fields.type}` : ''}
                      {fields.established_year ? ` · Est. ${fields.established_year}` : ''}
                    </p>
                    <div className="mt-2 flex flex-wrap gap-1.5">
                      {fields.naac_grade && <Badge tone="blue">NAAC {fields.naac_grade}</Badge>}
                      {fields.nirf_rank && <Badge tone="navy">NIRF #{fields.nirf_rank}</Badge>}
                      <Badge tone={flags.participating ? 'green' : 'default'}>
                        {flags.participating ? 'Direct apply on College360' : 'Apply via official portal'}
                      </Badge>
                      <Badge tone="amber">{desiredStatus}</Badge>
                    </div>
                    {fields.description && <p className="mt-2 max-w-2xl text-sm text-slate-600">{fields.description}</p>}
                  </div>
                </div>
              </div>

              <div className="grid gap-3 sm:grid-cols-3 lg:grid-cols-4">
                {SECTION_NAMES.map((s) => (
                  <div key={s} className="rounded-xl border border-slate-200 bg-white px-4 py-3">
                    <p className="text-xs font-medium uppercase tracking-wide text-muted">{s.replace(/_/g, ' ')}</p>
                    <p className="mt-0.5 text-lg font-bold text-ink">
                      {sectionCounts[s]}
                      {s === 'images' && pendingImages.length > 0 && (
                        <span className="text-sm font-medium text-amber-700"> + {pendingImages.length} queued</span>
                      )}
                    </p>
                  </div>
                ))}
              </div>

              {publishErrors.length > 0 ? (
                <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-900" role="alert">
                  <p className="font-semibold">Not ready to publish yet:</p>
                  <ul className="mt-1 list-inside list-disc">
                    {publishErrors.map((e, i) => (
                      <li key={i}>{e}</li>
                    ))}
                  </ul>
                </div>
              ) : (
                <p className="rounded-xl border border-green-200 bg-green-50 px-4 py-3 text-sm text-green-900">
                  Required fields are complete. Saving will {collegeId ? 'update' : 'create'} the college,
                  sync every section row above (existing rows updated, new rows added, removed rows deleted)
                  {pendingImages.length > 0 ? `, upload ${pendingImages.length} queued image(s)` : ''} and set
                  the status to “{desiredStatus}”.
                </p>
              )}

              <div className="flex flex-wrap gap-2 [&>*]:flex-1 sm:[&>*]:flex-none">
                <Button variant="outline" onClick={() => publish()} disabled={busy !== null || publishErrors.length > 0}>
                  {busy === 'publish' ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <Check className="h-4 w-4" aria-hidden />}
                  {desiredStatus === 'published' ? 'Save & publish' : desiredStatus === 'archived' ? 'Save & archive' : 'Save as draft profile'}
                </Button>
                {isSuper &&
                  (!collegeId ||
                    ['pending_review', 'info_requested', 'draft', 'published'].includes(currentStatus ?? '')) && (
                    <Button onClick={() => publish(true)} disabled={busy !== null || publishErrors.length > 0}>
                      {busy === 'publish' ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <CheckCircle2 className="h-4 w-4" aria-hidden />}
                      Approve and Publish
                    </Button>
                  )}
                <Button variant="outline" onClick={saveDraft} disabled={busy !== null}>
                  <Save className="h-4 w-4" aria-hidden /> Save draft instead
                </Button>
              </div>
              {isSuper && (
                <p className="text-xs text-muted">
                  “Approve and Publish” saves the profile, records your super-admin approval in the
                  college’s approval history, and makes it public immediately. A normal save never
                  approves — the college stays private until approved here or in the review queue.
                </p>
              )}

              {collegeId && (
                <div className="rounded-2xl border border-slate-200 p-4">
                  <h4 className="text-sm font-semibold text-ink">Profile actions</h4>
                  <p className="mt-0.5 text-sm text-slate-600">
                    These act immediately on the saved profile, without saving unsaved edits.
                  </p>
                  <div className="mt-3 flex flex-wrap gap-2 [&>*]:flex-1 sm:[&>*]:flex-none">
                    {isSuper &&
                      ['pending_review', 'info_requested', 'draft'].includes(currentStatus ?? '') && (
                        <Link to={`/admin/review/${collegeId}`} className="btn-primary">
                          <CheckCircle2 className="h-4 w-4" aria-hidden /> Review &amp; approve
                        </Link>
                      )}
                    {isSuper && (
                      <>
                        <Button variant="outline" size="sm" disabled={busy !== null} onClick={() => quickAction('publish')}>
                          <Eye className="h-4 w-4" aria-hidden /> Publish now
                        </Button>
                        <Button variant="outline" size="sm" disabled={busy !== null} onClick={() => quickAction('unpublish')}>
                          <EyeOff className="h-4 w-4" aria-hidden /> Unpublish
                        </Button>
                        <Button variant="outline" size="sm" disabled={busy !== null} onClick={() => quickAction('archive')}>
                          <Archive className="h-4 w-4" aria-hidden /> Archive
                        </Button>
                      </>
                    )}
                    {isSuper && (
                      <Button variant="danger" size="sm" disabled={busy !== null} onClick={deleteCollege}>
                        <Trash2 className="h-4 w-4" aria-hidden /> Delete permanently
                      </Button>
                    )}
                  </div>
                  {!isSuper && (
                    <p className="mt-2 text-xs text-muted">
                      Publishing, unpublishing, archiving and permanent deletion are super-admin
                      only — approval happens in the review queue.
                    </p>
                  )}
                </div>
              )}
            </div>
          )}
        </CardContent>
      </Card>

      <div className="mt-4 flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
        <Button
          variant="outline"
          className="w-full sm:w-auto"
          disabled={step === 0 || busy !== null}
          onClick={() => { setErrors([]); setStep((s) => Math.max(0, s - 1)); window.scrollTo({ top: 0, behavior: 'smooth' }) }}
        >
          <ArrowLeft className="h-4 w-4" aria-hidden /> Previous
        </Button>
        <div className="flex w-full flex-wrap gap-2 sm:w-auto [&>*]:flex-1 sm:[&>*]:flex-none">
          <Button variant="ghost" onClick={saveDraft} disabled={busy !== null}>
            <Save className="h-4 w-4" aria-hidden /> Save draft
          </Button>
          {step < STEPS.length - 1 ? (
            <Button onClick={goNext} disabled={busy !== null}>
              Next: {STEPS[step + 1]} <ArrowRight className="h-4 w-4" aria-hidden />
            </Button>
          ) : (
            <Button onClick={() => publish()} disabled={busy !== null || publishErrors.length > 0}>
              <Check className="h-4 w-4" aria-hidden /> {desiredStatus === 'published' ? 'Save & publish' : 'Save profile'}
            </Button>
          )}
        </div>
      </div>

      <p className="mt-6 text-sm">
        <Link to={isSuper ? '/admin' : '/dashboard'} className="font-medium text-royal hover:underline">
          ← Back to {isSuper ? 'super admin' : 'dashboard'}
        </Link>
        {isSuper && (
          <>
            {' · '}
            <Link to="/admin/import" className="font-medium text-royal hover:underline">Bulk import colleges</Link>
          </>
        )}
      </p>
    </div>
  )
}
