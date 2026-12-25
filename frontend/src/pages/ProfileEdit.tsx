// /profile/edit — edit the caller's student profile (protected).
// Saves via PUT /api/profile/me and shows the enrolment-verification
// section with its current status. Verification is a manual step done by
// a moderator — the page says so honestly instead of promising instant
// verification.
import { useEffect, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { OptionSelect } from '../components/OptionSelect'
import { BRANCH_OPTIONS, COURSE_OPTIONS, EXAM_OPTIONS, graduationYearOptions } from '../lib/options'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Controller, useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import { BadgeCheck, Camera, Loader2, ShieldCheck, ShieldAlert, ShieldQuestion, Upload } from 'lucide-react'
import { api, API_URL, ApiClientError, authHeaders } from '../lib/api'
import { useAuth } from '../context/AuthContext'
import { ProfileAvatar } from '../components/ProfileAvatar'
import { EmptyState } from '../components/EmptyState'
import { ErrorState } from '../components/ErrorState'
import { LoadingSkeleton } from '../components/LoadingSkeleton'
import { Button } from '../components/ui/button'
import { Input, Select, Textarea } from '../components/ui/input'
import { Badge } from '../components/ui/badge'

const optionalYear = (min: number, max: number) =>
  z.preprocess(
    (v) => (v === '' || v === undefined || v === null || Number.isNaN(Number(v)) ? undefined : Number(v)),
    z.number().int().min(min).max(max).optional(),
  )

const optionalUrl = z.preprocess(
  (v) => (typeof v === 'string' && v.trim() === '' ? undefined : v),
  z.string().url('Enter a valid URL, or leave this blank.').optional(),
)

const profileSchema = z.object({
  full_name: z.string().trim().min(1, 'Please enter your full name.').max(200),
  college_id: z.string().optional(),
  course: z.string().trim().max(200).optional(),
  course_other: z.string().trim().max(200).optional(),
  branch: z.string().trim().max(200).optional(),
  branch_other: z.string().trim().max(200).optional(),
  academic_year: optionalYear(1, 6),
  graduation_year: optionalYear(1900, 2100),
  bio: z.string().trim().max(1000).optional(),
  headline: z.string().trim().max(120).optional(),
  about: z.string().trim().max(2000).optional(),
  cover_url: optionalUrl,
  skills: z.string().max(1000).optional(),
  interests: z.string().max(1000).optional(),
  achievements: z.string().trim().max(1000).optional(),
  avatar_url: optionalUrl,
  is_public: z.boolean(),
  member_type: z.enum(['current_student', 'aspiring_student', 'passed_out']),
  target_college_id: z.string().optional(),
  target_exam: z.string().trim().max(100).optional(),
  expected_admission_year: optionalYear(2000, 2100),
  current_position: z.string().trim().max(200).optional(),
  company: z.string().trim().max(200).optional(),
}).superRefine((v, ctx) => {
  // Member-type-first logic: current/passed_out must name their college;
  // aspiring has no enrolled college at all.
  if (v.member_type !== 'aspiring_student' && !v.college_id) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['college_id'],
      message: v.member_type === 'passed_out'
        ? 'Select the college you graduated from.'
        : 'Select your college, or choose Aspiring student above.',
    })
  }
})

type ProfileValues = z.infer<typeof profileSchema>

const PHOTO_MIME = ['image/jpeg', 'image/png', 'image/webp']
const PHOTO_MAX_BYTES = 5 * 1024 * 1024

const COURSE_ALIASES: Record<string, string> = {
  btech: 'B.Tech', 'b.tech': 'B.Tech', be: 'B.E.', mtech: 'M.Tech',
  bsc: 'B.Sc', msc: 'M.Sc', bcom: 'B.Com', mcom: 'M.Com',
  bpharm: 'B.Pharm', barch: 'B.Arch', bdes: 'B.Des',
}
const BRANCH_ALIASES: Record<string, string> = {
  cse: 'Computer Science & Engineering',
  'computer science': 'Computer Science & Engineering',
  it: 'Information Technology', ece: 'Electronics & Communication',
  eee: 'Electrical & Electronics', mech: 'Mechanical Engineering',
  civil: 'Civil Engineering',
}
/** Map a saved free-text value to a dropdown option, or '__other__'. */
function toOption(value: string | null | undefined, options: string[], aliases: Record<string, string>) {
  const v = (value ?? '').trim()
  if (!v) return { select: '', other: '' }
  const alias = aliases[v.toLowerCase().replace(/\s+/g, ' ')]
  if (alias) return { select: alias, other: '' }
  const exact = options.find((o) => o.toLowerCase() === v.toLowerCase())
  return exact ? { select: exact, other: '' } : { select: '__other__', other: v }
}
const fromOption = (select?: string, other?: string) =>
  select === '__other__' ? other?.trim() || null : select?.trim() || null

/** PUT a file to a signed URL with real upload progress (fetch has none). */
function putFileWithProgress(
  url: string,
  file: File,
  onProgress: (pct: number) => void,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    xhr.open('PUT', url)
    xhr.setRequestHeader('Content-Type', file.type)
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress(Math.round((e.loaded / e.total) * 100))
    }
    xhr.onload = () =>
      xhr.status >= 200 && xhr.status < 300
        ? resolve()
        : reject(new Error('The file upload failed. Please try again.'))
    xhr.onerror = () => reject(new Error('The file upload failed. Check your connection and try again.'))
    xhr.send(file)
  })
}

/**
 * Profile-photo upload endpoints (audit contract). The shared api client
 * does not carry them, so they are called directly with the same base
 * URL, auth header and error shape. The public `profile-photos` bucket
 * is created in the Supabase dashboard; until it exists the endpoint
 * answers 503, which is shown honestly instead of a fake success.
 */
async function requestPhotoUpload(
  token: string,
  input: { fileName: string; mimeType: string; size: number },
): Promise<{ uploadUrl: string; path: string }> {
  const res = await fetch(`${API_URL}/api/profile/me/photo/request-upload`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...authHeaders(token) },
    body: JSON.stringify(input),
  })
  let body: unknown = null
  try {
    body = await res.json()
  } catch {
    body = null
  }
  if (!res.ok) {
    const msg =
      body && typeof body === 'object' && 'error' in body && typeof (body as { error: unknown }).error === 'string'
        ? (body as { error: string }).error
        : `Request failed (${res.status})`
    throw new ApiClientError(msg, res.status)
  }
  return body as { uploadUrl: string; path: string }
}

async function confirmPhotoUpload(
  token: string,
  input: { path: string },
): Promise<{ avatar_url?: string | null }> {
  const res = await fetch(`${API_URL}/api/profile/me/photo/confirm`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...authHeaders(token) },
    body: JSON.stringify(input),
  })
  let body: unknown = null
  try {
    body = await res.json()
  } catch {
    body = null
  }
  if (!res.ok) {
    const msg =
      body && typeof body === 'object' && 'error' in body && typeof (body as { error: unknown }).error === 'string'
        ? (body as { error: string }).error
        : `Request failed (${res.status})`
    throw new ApiClientError(msg, res.status)
  }
  return body as { avatar_url?: string | null }
}

function splitList(value?: string): string[] {
  return (value ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
}

export function ProfileEditPage() {
  const { user, role, getToken } = useAuth()
  const [showNameType, setShowNameType] = useState(false)
  const [searchParams] = useSearchParams()
  const typeParam = searchParams.get('type')
  const typeFromRegistration = role === 'current_student' ? 'current_student'
    : role === 'alumni' ? 'passed_out'
    : role === 'student' ? 'aspiring_student' : null
  const initialType = typeParam === 'aspiring_student' || typeParam === 'passed_out' || typeParam === 'current_student'
    ? typeParam : typeFromRegistration ?? 'current_student'
  const queryClient = useQueryClient()
  const [saveMsg, setSaveMsg] = useState<string | null>(null)
  const [saveError, setSaveError] = useState<string | null>(null)
  const [verifyMsg, setVerifyMsg] = useState<string | null>(null)
  const [verifyError, setVerifyError] = useState<string | null>(null)
  const [documentUrl, setDocumentUrl] = useState('')
  const [requesting, setRequesting] = useState(false)
  const [photoFile, setPhotoFile] = useState<File | null>(null)
  const [photoProgress, setPhotoProgress] = useState<number | null>(null)
  const [photoUploading, setPhotoUploading] = useState(false)
  const [photoMsg, setPhotoMsg] = useState<string | null>(null)
  const [photoError, setPhotoError] = useState<string | null>(null)
  const [photoNotConfigured, setPhotoNotConfigured] = useState(false)

  const myProfile = useQuery({
    queryKey: ['my-profile'],
    queryFn: async () => {
      const token = await getToken()
      if (!token) throw new ApiClientError('Log in to edit your profile.', 401)
      try {
        return await api.getMyProfile(token)
      } catch (e) {
        // 404 = the caller has no profile row yet: start from a blank form.
        if (e instanceof ApiClientError && e.status === 404) return null
        throw e
      }
    },
    retry: false,
  })

  const verification = useQuery({
    queryKey: ['my-verification'],
    queryFn: async () => {
      const token = await getToken()
      if (!token) throw new ApiClientError('Log in to view verification.', 401)
      return api.getMyVerification(token)
    },
    retry: false,
  })

  const colleges = useQuery({
    queryKey: ['colleges', 'all-for-filter'],
    queryFn: () => api.listColleges({ limit: 100 }),
    staleTime: 5 * 60_000,
  })

  const {
    register,
    handleSubmit,
    reset,
    watch,
    control,
    setValue,
    formState: { errors, isSubmitting },
  } = useForm<ProfileValues>({
    resolver: zodResolver(profileSchema),
    defaultValues: {
      full_name: (user?.user_metadata?.full_name as string | undefined) ?? '',
      college_id: '',
      course: '',
      course_other: '',
      branch: '',
      branch_other: '',
      academic_year: undefined,
      graduation_year: undefined,
      bio: '',
      headline: '',
      about: '',
      cover_url: '',
      skills: '',
      interests: '',
      achievements: '',
      avatar_url: '',
      is_public: true,
      member_type: initialType,
      target_college_id: '',
      target_exam: '',
      expected_admission_year: undefined,
      current_position: '',
      company: '',
    },
  })

  // Prefill the form once the profile loads (only once — afterwards the
  // user's edits own the form state).
  const loaded = myProfile.data !== undefined
  useEffect(() => {
    if (!loaded) return
    const p = myProfile.data
    reset({
      full_name: p?.full_name ?? (user?.user_metadata?.full_name as string | undefined) ?? '',
      college_id: p?.college_id ?? '',
      course: toOption(p?.course, COURSE_OPTIONS, COURSE_ALIASES).select,
      course_other: toOption(p?.course, COURSE_OPTIONS, COURSE_ALIASES).other,
      branch: toOption(p?.branch, BRANCH_OPTIONS, BRANCH_ALIASES).select,
      branch_other: toOption(p?.branch, BRANCH_OPTIONS, BRANCH_ALIASES).other,
      academic_year: p?.academic_year ?? undefined,
      graduation_year: p?.graduation_year ?? undefined,
      bio: p?.bio ?? '',
      headline: p?.headline ?? '',
      about: p?.about ?? '',
      cover_url: p?.cover_url ?? '',
      skills: (p?.skills ?? []).join(', '),
      interests: (p?.interests ?? []).join(', '),
      achievements: p?.achievements ?? '',
      avatar_url: p?.avatar_url ?? '',
      is_public: p?.is_public ?? true,
      member_type: p
        ? p.member_type === 'aspiring_student' || p.member_type === 'passed_out'
          ? p.member_type
          : 'current_student'
        : initialType,
      target_college_id: p?.target_college_id ?? '',
      target_exam: p?.target_exam ?? '',
      expected_admission_year: p?.expected_admission_year ?? undefined,
      current_position: p?.current_position ?? '',
      company: p?.company ?? '',
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loaded])

  const onSave = async (values: ProfileValues) => {
    setSaveMsg(null)
    setSaveError(null)
    const token = await getToken()
    if (!token) return
    try {
      await api.updateMyProfile(token, {
        full_name: values.full_name.trim(),
        college_id: values.member_type === 'aspiring_student' ? null : values.college_id || null,
        course: fromOption(values.course, values.course_other),
        branch: values.member_type === 'aspiring_student' ? null : fromOption(values.branch, values.branch_other),
        academic_year: values.member_type === 'current_student' ? values.academic_year ?? null : null,
        graduation_year: values.member_type === 'aspiring_student' ? null : values.graduation_year ?? null,
        bio: values.bio?.trim() || null,
        headline: values.headline?.trim() || null,
        about: values.about?.trim() || null,
        cover_url: values.cover_url?.trim() || null,
        skills: values.member_type === 'aspiring_student' ? [] : splitList(values.skills),
        interests: splitList(values.interests),
        achievements: values.member_type === 'aspiring_student' ? null : values.achievements?.trim() || null,
        avatar_url: values.avatar_url?.trim() || null,
        is_public: values.is_public,
        member_type: values.member_type,
        target_college_id: values.member_type === 'aspiring_student' ? values.target_college_id || null : null,
        target_exam: values.member_type === 'aspiring_student' ? values.target_exam?.trim() || null : null,
        expected_admission_year: values.member_type === 'aspiring_student' ? values.expected_admission_year ?? null : null,
        current_position: values.member_type === 'passed_out' ? values.current_position?.trim() || null : null,
        company: values.member_type === 'passed_out' ? values.company?.trim() || null : null,
      })
      setSaveMsg(isCreate ? 'Profile complete ho gaya.' : 'Profile saved.')
      await queryClient.invalidateQueries({ queryKey: ['my-profile'] })
      await queryClient.invalidateQueries({ queryKey: ['students'] })
      await queryClient.invalidateQueries({ queryKey: ['student'] })
    } catch (e) {
      setSaveError(e instanceof ApiClientError ? e.message : 'Profile could not be saved. Please try again.')
    }
  }

  /** File picker → request-upload → PUT to the signed URL → confirm.
   * The confirmed photo becomes the profile avatar immediately. */
  const uploadPhoto = async () => {
    setPhotoMsg(null)
    setPhotoError(null)
    setPhotoNotConfigured(false)
    if (!photoFile) return
    if (!PHOTO_MIME.includes(photoFile.type)) {
      setPhotoError('Only JPEG, PNG and WebP photos are accepted.')
      return
    }
    if (photoFile.size > PHOTO_MAX_BYTES) {
      setPhotoError('Photos must be 5 MB or smaller.')
      return
    }
    const token = await getToken()
    if (!token) return
    setPhotoUploading(true)
    setPhotoProgress(0)
    try {
      const { uploadUrl, path } = await requestPhotoUpload(token, {
        fileName: photoFile.name,
        mimeType: photoFile.type,
        size: photoFile.size,
      })
      await putFileWithProgress(uploadUrl, photoFile, setPhotoProgress)
      const confirmed = await confirmPhotoUpload(token, { path })
      // The confirm response may not carry the public URL — re-read
      // the profile so the form holds the real avatar URL.
      const fresh = confirmed.avatar_url ? null : await api.getMyProfile(token)
      const url = confirmed.avatar_url ?? fresh?.avatar_url ?? null
      if (url) setValue('avatar_url', url)
      setPhotoMsg(`${photoFile.name} uploaded — this is now your profile photo.`)
      setPhotoFile(null)
      await queryClient.invalidateQueries({ queryKey: ['my-profile'] })
      await queryClient.invalidateQueries({ queryKey: ['students'] })
      await queryClient.invalidateQueries({ queryKey: ['student'] })
    } catch (e) {
      if (e instanceof ApiClientError && e.status === 503) {
        setPhotoNotConfigured(true)
      } else {
        setPhotoError(e instanceof ApiClientError ? e.message : 'The photo upload failed. Please try again.')
      }
    } finally {
      setPhotoUploading(false)
      setPhotoProgress(null)
    }
  }

  const requestVerification = async () => {
    setVerifyMsg(null)
    setVerifyError(null)
    const token = await getToken()
    if (!token) return
    const collegeId = watch('college_id') || myProfile.data?.college_id || null
    setRequesting(true)
    try {
      await api.requestVerification(token, {
        college_id: collegeId,
        document_url: documentUrl.trim() || null,
      })
      setVerifyMsg('Verification requested. A moderator will review it — this is a manual step, so it may take some time.')
      await queryClient.invalidateQueries({ queryKey: ['my-verification'] })
    } catch (e) {
      setVerifyError(e instanceof ApiClientError ? e.message : 'Verification could not be requested. Please try again.')
    } finally {
      setRequesting(false)
    }
  }

  const isCreate = myProfile.data === null
  const knownName = ((user?.user_metadata?.full_name as string | undefined) ?? '').trim()
  // Registration already captured name + type: completion asks only the
  // remaining type-specific fields (Change re-opens name/type).
  const nameTypeKnown = isCreate && Boolean(knownName) && Boolean(typeFromRegistration ?? typeParam)
  const hideNameType = nameTypeKnown && !showNameType
  const TYPE_LABELS = { aspiring_student: 'Aspiring student', current_student: 'Current student', passed_out: 'Passed out' } as const
  const vStatus = verification.data?.status ?? 'none'
  const watchedMemberType = watch('member_type')
  const notEnrolled = watchedMemberType === 'aspiring_student' || watchedMemberType === 'passed_out'

  if (myProfile.isPending || verification.isPending) {
    return (
      <div className="container-x py-8">
        <LoadingSkeleton lines={6} />
      </div>
    )
  }
  if (myProfile.isError) {
    return (
      <div className="container-x py-8">
        <ErrorState error={myProfile.error} onRetry={() => myProfile.refetch()} title="Could not load your profile" />
      </div>
    )
  }

  return (
    <div className="container-x max-w-3xl py-8">
      <h1 className="text-2xl font-bold tracking-tight text-slate-900">{isCreate ? 'Complete your profile' : 'Edit my profile'}</h1>
      <p className="mt-1 text-slate-600">
        {isCreate
          ? 'Bas kuch details bachi hain — naam aur type registration par ho gaya tha.'
          : 'This is the public profile other students see in the Network directory.'}
      </p>

      <form onSubmit={handleSubmit(onSave)} className="mt-6 space-y-4 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5" noValidate>
        {watchedMemberType !== 'aspiring_student' && (
        <div>
          <span className="label">Profile photo (optional)</span>
          <div className="mt-1 flex flex-wrap items-center gap-3 sm:gap-4">
            <ProfileAvatar
              profile={{ avatar_url: watch('avatar_url')?.trim() || null, full_name: watch('full_name') }}
              size="lg"
            />
            <div className="min-w-0 flex-1 basis-48">
              <input
                type="file"
                accept="image/jpeg,image/png,image/webp"
                onChange={(e) => {
                  setPhotoFile(e.target.files?.[0] ?? null)
                  setPhotoMsg(null)
                  setPhotoError(null)
                }}
                aria-label="Choose a profile photo"
                className="block w-full min-w-0 text-sm text-slate-600 file:mr-3 file:min-h-10 file:rounded-lg file:border file:border-slate-300 file:bg-white file:px-3 file:py-2 file:text-sm file:font-medium file:text-slate-900 hover:file:bg-slate-50"
              />
              <p className="mt-1 text-xs text-slate-600">JPEG, PNG or WebP, up to 5 MB.</p>
            </div>
            <Button className="min-h-10 w-full sm:min-h-8 sm:w-auto" onClick={uploadPhoto} disabled={!photoFile || photoUploading} size="sm">
              {photoUploading ? (
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
              ) : (
                <Upload className="h-4 w-4" aria-hidden />
              )}
              {photoUploading ? 'Uploading…' : 'Upload photo'}
            </Button>
          </div>
          {photoProgress !== null && (
            <div className="mt-3" aria-label={`Upload progress ${photoProgress}%`}>
              <div className="h-2 w-full overflow-hidden rounded-full bg-slate-200">
                <div className="h-full bg-[#1E2A78] transition-all" style={{ width: `${photoProgress}%` }} />
              </div>
              <p className="mt-1 text-xs text-slate-600">Uploading… {photoProgress}%</p>
            </div>
          )}
          {photoMsg && (
            <p className="mt-2 text-sm font-medium text-green-700" role="status">{photoMsg}</p>
          )}
          {photoError && (
            <p className="mt-2 text-sm text-danger" role="alert">{photoError}</p>
          )}
          {photoNotConfigured && (
            <p className="mt-2 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800" role="alert">
              <Camera className="mr-1 inline h-4 w-4" aria-hidden />
              Photo uploads are not set up yet — the <code>profile-photos</code> storage bucket has not
              been created in the Supabase dashboard. You can still paste a photo URL below.
            </p>
          )}
        </div>
        )}

        {hideNameType && (
          <div className="flex flex-wrap items-center gap-2 rounded-xl border border-slate-200 bg-slate-50 p-3 text-sm">
            <span className="font-semibold text-slate-900">{watch('full_name') || knownName}</span>
            <Badge tone="outline">{TYPE_LABELS[watchedMemberType]}</Badge>
            <button type="button" onClick={() => setShowNameType(true)} className="ml-auto min-h-9 font-semibold text-royal hover:underline">
              Change
            </button>
          </div>
        )}

        {!hideNameType && (
        <div>
          <label htmlFor="pe-name" className="label">Full name *</label>
          <Input id="pe-name" {...register('full_name')} />
          {errors.full_name && <p className="mt-1 text-sm text-danger">{errors.full_name.message}</p>}
        </div>
        )}

        {!hideNameType && (
        <fieldset>
          <legend className="label">I am a… *</legend>
          <div className="mt-1 grid gap-2 sm:grid-cols-3">
            {([
              ['aspiring_student', 'Aspiring student', 'Preparing for admission / exams'],
              ['current_student', 'Current student', 'Enrolled in a college now'],
              ['passed_out', 'Passed out', 'Graduated from a college'],
            ] as const).map(([value, label, hint]) => (
              <label
                key={value}
                className={`flex min-h-11 cursor-pointer items-start gap-2 rounded-xl border p-3 text-sm ${
                  watchedMemberType === value
                    ? 'border-[#1E2A78] bg-indigo-50 font-semibold text-slate-900'
                    : 'border-slate-300 bg-white text-slate-700'
                }`}
              >
                <input
                  type="radio"
                  value={value}
                  {...register('member_type')}
                  className="mt-0.5 h-5 w-5 shrink-0 accent-[#1E2A78] sm:h-4 sm:w-4"
                />
                <span>{label}<span className="block text-xs font-normal text-slate-600">{hint}</span></span>
              </label>
            ))}
          </div>
          <p className="mt-1 text-xs text-slate-600">
            {watchedMemberType === 'aspiring_student'
              ? 'You have no enrolled college yet — pick the college you are aiming for below.'
              : watchedMemberType === 'passed_out'
                ? 'Pick the college you graduated from below.'
                : 'Pick the college you study at below.'}
          </p>
        </fieldset>
        )}

        {watchedMemberType !== 'aspiring_student' && (
        <div>
          <label htmlFor="pe-college" className="label">{watchedMemberType === 'passed_out' ? 'College you graduated from *' : 'Your college *'}</label>
          <Controller
            name="college_id"
            control={control}
            render={({ field }) => (
              <Select
                id="pe-college"
                value={field.value ?? ''}
                onChange={(e) => field.onChange(e.target.value)}
                onBlur={field.onBlur}
              >
                <option value="">Select your college</option>
                {(colleges.data?.data ?? []).map((c) => (
                  <option key={c.id} value={c.id}>{c.name}</option>
                ))}
              </Select>
            )}
          />
                  {errors.college_id && <p className="mt-1 text-sm text-danger">{errors.college_id.message}</p>}
        </div>

        )}

        {watch('member_type') === 'aspiring_student' && (
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="pe-target-exam" className="label">Kaun se exam ki taiyaari kar rahe ho? (Target exam)</label>
              <Controller name="target_exam" control={control} render={({ field }) => (
  <OptionSelect id="pe-target-exam" value={field.value ?? ''} onChange={field.onChange} options={EXAM_OPTIONS} placeholder="Select exam" />
)} />
              {errors.target_exam && <p className="mt-1 text-sm text-danger">{errors.target_exam.message}</p>}
            </div>
            <div>
              <label htmlFor="pe-expected-year" className="label">Kab admission lena hai? (Expected admission year)</label>
              <Controller name="expected_admission_year" control={control} render={({ field }) => (
                <OptionSelect id="pe-expected-year" value={field.value ? String(field.value) : ''} onChange={(v) => field.onChange(v ? Number(v) : undefined)} options={[0,1,2,3].map((i) => String(new Date().getFullYear() + i))} placeholder="Select year" allowOther={false} />
              )} />
            </div>
          </div>
        )}

        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label htmlFor="pe-course" className="label">{watchedMemberType === 'aspiring_student' ? 'Kaun sa course lena hai? (Course you want to join)' : 'Course'}</label>
            <Controller
              name="course"
              control={control}
              render={({ field }) => (
                <Select id="pe-course" value={field.value ?? ''} onChange={(e) => field.onChange(e.target.value)} onBlur={field.onBlur}>
                  <option value="">Select course</option>
                  {COURSE_OPTIONS.map((c) => (
                    <option key={c} value={c}>{c}</option>
                  ))}
                  <option value="__other__">Other</option>
                </Select>
              )}
            />
            {watch('course') === '__other__' && (
              <Input className="mt-2" {...register('course_other')} placeholder="Enter your course" aria-label="Other course" />
            )}
            {errors.course && <p className="mt-1 text-sm text-danger">{errors.course.message}</p>}
          </div>
          {watchedMemberType === 'aspiring_student' && (
            <div>
              <label htmlFor="pe-target-college" className="label">Kis college me admission lena hai? (Target college)</label>
              <Controller
                name="target_college_id"
                control={control}
                render={({ field }) => (
                  <Select
                    id="pe-target-college"
                    value={field.value ?? ''}
                    onChange={(e) => field.onChange(e.target.value)}
                    onBlur={field.onBlur}
                  >
                    <option value="">No target college selected</option>
                    {(colleges.data?.data ?? []).map((c) => (
                      <option key={c.id} value={c.id}>{c.name}</option>
                    ))}
                  </Select>
                )}
              />
            </div>
          )}
          {watchedMemberType !== 'aspiring_student' && (
          <div>
            <label htmlFor="pe-branch" className="label">Branch</label>
            <Controller
              name="branch"
              control={control}
              render={({ field }) => (
                <Select id="pe-branch" value={field.value ?? ''} onChange={(e) => field.onChange(e.target.value)} onBlur={field.onBlur}>
                  <option value="">Select branch</option>
                  {BRANCH_OPTIONS.map((b) => (
                    <option key={b} value={b}>{b}</option>
                  ))}
                  <option value="__other__">Other</option>
                </Select>
              )}
            />
            {watch('branch') === '__other__' && (
              <Input className="mt-2" {...register('branch_other')} placeholder="Enter your branch" aria-label="Other branch" />
            )}
            {errors.branch && <p className="mt-1 text-sm text-danger">{errors.branch.message}</p>}
          </div>
          )}
        </div>

        {watchedMemberType === 'current_student' && (
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="pe-year" className="label">Academic year (1–6)</label>
              <Controller name="academic_year" control={control} render={({ field }) => (
                <Select id="pe-year" value={field.value ?? ''} onChange={(e) => field.onChange(e.target.value ? Number(e.target.value) : undefined)} onBlur={field.onBlur}>
                  <option value="">Select year</option>
                  {[1, 2, 3, 4, 5, 6].map((y) => (
                    <option key={y} value={y}>Year {y}</option>
                  ))}
                </Select>
              )} />
              {errors.academic_year && <p className="mt-1 text-sm text-danger">{errors.academic_year.message}</p>}
            </div>
            <div>
              <label htmlFor="pe-grad" className="label">Graduation year</label>
              <Controller name="graduation_year" control={control} render={({ field }) => (
                <OptionSelect id="pe-grad" value={field.value ? String(field.value) : ''} onChange={(v) => field.onChange(v ? Number(v) : undefined)} options={graduationYearOptions()} placeholder="Select graduation year" allowOther={false} />
              )} />
              {errors.graduation_year && <p className="mt-1 text-sm text-danger">{errors.graduation_year.message}</p>}
            </div>
          </div>
        )}

        {watchedMemberType === 'passed_out' && (
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="pe-grad" className="label">Graduation year</label>
              <Controller name="graduation_year" control={control} render={({ field }) => (
                <OptionSelect id="pe-grad" value={field.value ? String(field.value) : ''} onChange={(v) => field.onChange(v ? Number(v) : undefined)} options={graduationYearOptions()} placeholder="Select graduation year" allowOther={false} />
              )} />
              {errors.graduation_year && <p className="mt-1 text-sm text-danger">{errors.graduation_year.message}</p>}
            </div>
            <div>
              <label htmlFor="pe-position" className="label">Current position (optional)</label>
              <Input id="pe-position" {...register('current_position')} placeholder="e.g. Software Engineer" />
            </div>
            <div>
              <label htmlFor="pe-company" className="label">Company (optional)</label>
              <Input id="pe-company" {...register('company')} placeholder="Where you work now" />
            </div>
          </div>
        )}

        <div className="grid gap-4 sm:grid-cols-2">
          {watchedMemberType !== 'aspiring_student' && (
          <div>
            <label htmlFor="pe-skills" className="label">Skills (comma-separated)</label>
            <Input id="pe-skills" {...register('skills')} placeholder="React, Python, Design (up to 20)" />
          </div>
          )}
          <div>
            <label htmlFor="pe-interests" className="label">Interests (optional, comma-separated)</label>
            <Input id="pe-interests" {...register('interests')} placeholder="Robotics, Music, Cricket (up to 20)" />
          </div>
        </div>

        <div>
          <label htmlFor="pe-headline" className="label">Headline (optional)</label>
          <Input
            id="pe-headline"
            {...register('headline')}
            placeholder={watchedMemberType === 'aspiring_student' ? 'e.g. JEE 2027 aspirant | Target: KL University' : 'e.g. B.Tech CSE @ KL University | React developer'}
            maxLength={120}
          />
          <p className="mt-1 text-xs text-muted">One line under your name, like LinkedIn. Optional for everyone.</p>
          {errors.headline && <p className="mt-1 text-sm text-danger">{errors.headline.message}</p>}
        </div>

        <div>
          <label htmlFor="pe-bio" className="label">Bio (optional)</label>
          <Textarea id="pe-bio" {...register('bio')} placeholder="A short introduction…" maxLength={1000} />
          {errors.bio && <p className="mt-1 text-sm text-danger">{errors.bio.message}</p>}
        </div>

        <div>
          <label htmlFor="pe-about" className="label">About (optional)</label>
          <Textarea
            id="pe-about"
            {...register('about')}
            placeholder="Tell your story — interests, goals, projects, what you are looking for on College360…"
            maxLength={2000}
            rows={4}
          />
          {errors.about && <p className="mt-1 text-sm text-danger">{errors.about.message}</p>}
        </div>

        <div>
          <label htmlFor="pe-cover" className="label">Cover banner image URL (optional)</label>
          <Input id="pe-cover" {...register('cover_url')} placeholder="https://… (wide banner image)" inputMode="url" />
          {errors.cover_url && <p className="mt-1 text-sm text-danger">{errors.cover_url.message}</p>}
        </div>

        {watchedMemberType !== 'aspiring_student' && (
        <div>
          <label htmlFor="pe-achievements" className="label">Achievements</label>
          <Textarea id="pe-achievements" {...register('achievements')} placeholder="Hackathon wins, scholarships, projects…" maxLength={1000} rows={3} />
        </div>
        )}

        {watchedMemberType !== 'aspiring_student' && (
        <div>
          <label htmlFor="pe-avatar" className="label">Profile photo URL (optional)</label>
          <Input id="pe-avatar" {...register('avatar_url')} placeholder="https://…" inputMode="url" />
          {errors.avatar_url && <p className="mt-1 text-sm text-danger">{errors.avatar_url.message}</p>}
        </div>
        )}

        <label className="flex min-h-11 cursor-pointer items-start gap-2 py-2 text-sm font-medium text-ink sm:min-h-0 sm:items-center sm:py-0">
          <input type="checkbox" {...register('is_public')} className="mt-0.5 h-5 w-5 shrink-0 accent-royal sm:mt-0 sm:h-4 sm:w-4" />
          Show my profile in the public student directory
        </label>

        <div className="flex flex-wrap items-center gap-3">
          <Button type="submit" className="w-full sm:w-auto" disabled={isSubmitting}>
            {isSubmitting ? 'Saving…' : isCreate ? 'Complete profile' : 'Save profile'}
          </Button>
          {saveMsg && <p className="text-sm font-medium text-green-700" role="status">{saveMsg}</p>}
          {saveError && <p className="text-sm text-danger" role="alert">{saveError}</p>}
        </div>
      </form>

      {/* Verification */}
      <section className="mt-6 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5" aria-label="Enrolment verification">
        <h2 className="flex items-start gap-2 text-lg font-bold text-ink">
          <ShieldCheck className="mt-0.5 h-5 w-5 shrink-0 text-royal" aria-hidden /> Enrolment verification
        </h2>
        <p className="mt-1 text-sm text-muted">
          {notEnrolled ? (
            <>
              Enrolment verification is only for students{' '}
              <strong className="font-medium">currently enrolled</strong> at a college — it gives
              them a verified badge. As an{' '}
              {watchedMemberType === 'aspiring_student' ? 'aspiring' : 'passed-out'} student there
              is nothing for you to verify; you can connect with verified students of any college
              through Student Connect.
            </>
          ) : (
            <>
              This only adds a verified badge to your profile — your normal profile already works
              for community, networking and messaging without it. A moderator checks your request
              against your college enrolment; it is not instant. To <strong className="font-medium">earn</strong> as
              a Verified Student (listed on your college&apos;s Student Connect page for premium
              consultations), apply separately from{' '}
              <a href="/student-connect/apply" className="font-medium text-royal hover:underline">
                Become a Verified Student &amp; earn
              </a>
              .
            </>
          )}
        </p>

        {verification.isError ? (
          <p className="mt-3 text-sm text-danger" role="alert">
            Could not load your verification status.{' '}
            <button type="button" className="inline-flex min-h-9 items-center font-semibold text-royal hover:underline sm:min-h-0" onClick={() => verification.refetch()}>
              Try again
            </button>
          </p>
        ) : vStatus === 'approved' ? (
          <p className="mt-3 flex items-start gap-2 text-sm font-semibold text-green-700">
            <BadgeCheck className="mt-0.5 h-5 w-5 shrink-0" aria-hidden /> Your enrolment is verified.
          </p>
        ) : vStatus === 'pending' ? (
          <p className="mt-3 flex items-start gap-2 text-sm font-semibold text-amber-700">
            <ShieldQuestion className="mt-0.5 h-5 w-5 shrink-0" aria-hidden /> Your verification request is pending review.
          </p>
        ) : notEnrolled ? (
          <p className="mt-3 text-sm text-slate-700">
            If you are actually enrolled at a college now, change your member type above to
            “Current student”, save your profile, and verification will become available here.
          </p>
        ) : (
          <div className="mt-4 space-y-3">
            {vStatus === 'rejected' && (
              <p className="flex items-start gap-2 text-sm font-semibold text-danger">
                <ShieldAlert className="mt-0.5 h-5 w-5 shrink-0" aria-hidden /> Your last verification request was rejected. You can request again.
              </p>
            )}
            {vStatus === 'none' && (
              <EmptyState
                title="Not verified yet"
                description="Request verification to get a verified badge on your profile."
                icon={<ShieldCheck className="h-6 w-6" aria-hidden />}
              />
            )}
            <div>
              <label htmlFor="pe-doc" className="label">Proof document URL (optional)</label>
              <Input
                id="pe-doc"
                value={documentUrl}
                onChange={(e) => setDocumentUrl(e.target.value)}
                placeholder="Link to your college ID card or enrolment letter, if hosted online"
                inputMode="url"
              />
              <p className="mt-1 text-xs text-muted">
                Uses the college selected in your profile above. Save your profile first if you changed it.
              </p>
            </div>
            <Button className="w-full sm:w-auto" onClick={requestVerification} disabled={requesting}>
              {requesting ? 'Requesting…' : 'Request verification'}
            </Button>
            {verifyMsg && <p className="text-sm font-medium text-green-700" role="status">{verifyMsg}</p>}
            {verifyError && <p className="text-sm text-danger" role="alert">{verifyError}</p>}
          </div>
        )}
        {vStatus === 'pending' && verifyMsg && (
          <p className="mt-3 text-sm font-medium text-green-700" role="status">{verifyMsg}</p>
        )}
      </section>

      <p className="mt-4 text-sm text-muted">
        <Badge tone="outline" className="max-w-full text-left leading-relaxed">Your email address is never shown on your public profile.</Badge>
      </p>
    </div>
  )
}
