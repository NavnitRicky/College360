// /profile/edit — edit the caller's student profile (protected).
// Saves via PUT /api/profile/me and shows the enrolment-verification
// section with its current status. Verification is a manual step done by
// a moderator — the page says so honestly instead of promising instant
// verification.
import { useEffect, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Controller, useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import { BadgeCheck, ShieldCheck, ShieldAlert, ShieldQuestion } from 'lucide-react'
import { api, ApiClientError } from '../lib/api'
import { useAuth } from '../context/AuthContext'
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
  branch: z.string().trim().max(200).optional(),
  academic_year: optionalYear(1, 6),
  graduation_year: optionalYear(1900, 2100),
  bio: z.string().trim().max(1000).optional(),
  skills: z.string().max(1000).optional(),
  interests: z.string().max(1000).optional(),
  achievements: z.string().trim().max(1000).optional(),
  avatar_url: optionalUrl,
  is_public: z.boolean(),
})

type ProfileValues = z.infer<typeof profileSchema>

function splitList(value?: string): string[] {
  return (value ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
}

export function ProfileEditPage() {
  const { user, getToken } = useAuth()
  const queryClient = useQueryClient()
  const [saveMsg, setSaveMsg] = useState<string | null>(null)
  const [saveError, setSaveError] = useState<string | null>(null)
  const [verifyMsg, setVerifyMsg] = useState<string | null>(null)
  const [verifyError, setVerifyError] = useState<string | null>(null)
  const [documentUrl, setDocumentUrl] = useState('')
  const [requesting, setRequesting] = useState(false)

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
    formState: { errors, isSubmitting },
  } = useForm<ProfileValues>({
    resolver: zodResolver(profileSchema),
    defaultValues: {
      full_name: (user?.user_metadata?.full_name as string | undefined) ?? '',
      college_id: '',
      course: '',
      branch: '',
      academic_year: undefined,
      graduation_year: undefined,
      bio: '',
      skills: '',
      interests: '',
      achievements: '',
      avatar_url: '',
      is_public: true,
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
      course: p?.course ?? '',
      branch: p?.branch ?? '',
      academic_year: p?.academic_year ?? undefined,
      graduation_year: p?.graduation_year ?? undefined,
      bio: p?.bio ?? '',
      skills: (p?.skills ?? []).join(', '),
      interests: (p?.interests ?? []).join(', '),
      achievements: p?.achievements ?? '',
      avatar_url: p?.avatar_url ?? '',
      is_public: p?.is_public ?? true,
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
        college_id: values.college_id || null,
        course: values.course?.trim() || null,
        branch: values.branch?.trim() || null,
        academic_year: values.academic_year ?? null,
        graduation_year: values.graduation_year ?? null,
        bio: values.bio?.trim() || null,
        skills: splitList(values.skills),
        interests: splitList(values.interests),
        achievements: values.achievements?.trim() || null,
        avatar_url: values.avatar_url?.trim() || null,
        is_public: values.is_public,
      })
      setSaveMsg('Profile saved.')
      await queryClient.invalidateQueries({ queryKey: ['my-profile'] })
      await queryClient.invalidateQueries({ queryKey: ['students'] })
      await queryClient.invalidateQueries({ queryKey: ['student'] })
    } catch (e) {
      setSaveError(e instanceof ApiClientError ? e.message : 'Profile could not be saved. Please try again.')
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

  const vStatus = verification.data?.status ?? 'none'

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
      <h1 className="text-3xl font-extrabold text-ink">Edit my profile</h1>
      <p className="mt-1 text-muted">
        This is the public profile other students see in the Network directory.
      </p>

      <form onSubmit={handleSubmit(onSave)} className="card mt-6 space-y-4 p-5" noValidate>
        <div>
          <label htmlFor="pe-name" className="label">Full name *</label>
          <Input id="pe-name" {...register('full_name')} />
          {errors.full_name && <p className="mt-1 text-sm text-danger">{errors.full_name.message}</p>}
        </div>

        <div>
          <label htmlFor="pe-college" className="label">College</label>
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
                <option value="">No college selected</option>
                {(colleges.data?.data ?? []).map((c) => (
                  <option key={c.id} value={c.id}>{c.name}</option>
                ))}
              </Select>
            )}
          />
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label htmlFor="pe-course" className="label">Course</label>
            <Input id="pe-course" {...register('course')} placeholder="e.g. B.Tech" />
            {errors.course && <p className="mt-1 text-sm text-danger">{errors.course.message}</p>}
          </div>
          <div>
            <label htmlFor="pe-branch" className="label">Branch</label>
            <Input id="pe-branch" {...register('branch')} placeholder="e.g. Computer Science" />
            {errors.branch && <p className="mt-1 text-sm text-danger">{errors.branch.message}</p>}
          </div>
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label htmlFor="pe-year" className="label">Academic year (1–6)</label>
            <Input id="pe-year" type="number" min={1} max={6} {...register('academic_year')} placeholder="e.g. 2" />
            {errors.academic_year && <p className="mt-1 text-sm text-danger">{errors.academic_year.message}</p>}
          </div>
          <div>
            <label htmlFor="pe-grad" className="label">Graduation year</label>
            <Input id="pe-grad" type="number" min={1900} max={2100} {...register('graduation_year')} placeholder="e.g. 2027" />
            {errors.graduation_year && <p className="mt-1 text-sm text-danger">{errors.graduation_year.message}</p>}
          </div>
        </div>

        <div>
          <label htmlFor="pe-bio" className="label">Bio</label>
          <Textarea id="pe-bio" {...register('bio')} placeholder="A short introduction…" maxLength={1000} />
          {errors.bio && <p className="mt-1 text-sm text-danger">{errors.bio.message}</p>}
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label htmlFor="pe-skills" className="label">Skills (comma-separated)</label>
            <Input id="pe-skills" {...register('skills')} placeholder="React, Python, Design" />
          </div>
          <div>
            <label htmlFor="pe-interests" className="label">Interests (comma-separated)</label>
            <Input id="pe-interests" {...register('interests')} placeholder="Robotics, Music, Cricket" />
          </div>
        </div>

        <div>
          <label htmlFor="pe-achievements" className="label">Achievements</label>
          <Textarea id="pe-achievements" {...register('achievements')} placeholder="Hackathon wins, scholarships, projects…" maxLength={1000} rows={3} />
        </div>

        <div>
          <label htmlFor="pe-avatar" className="label">Profile photo URL (optional)</label>
          <Input id="pe-avatar" {...register('avatar_url')} placeholder="https://…" inputMode="url" />
          {errors.avatar_url && <p className="mt-1 text-sm text-danger">{errors.avatar_url.message}</p>}
        </div>

        <label className="flex cursor-pointer items-center gap-2 text-sm font-medium text-ink">
          <input type="checkbox" {...register('is_public')} className="h-4 w-4 accent-royal" />
          Show my profile in the public student directory
        </label>

        <div className="flex flex-wrap items-center gap-3">
          <Button type="submit" disabled={isSubmitting}>
            {isSubmitting ? 'Saving…' : 'Save profile'}
          </Button>
          {saveMsg && <p className="text-sm font-medium text-green-700" role="status">{saveMsg}</p>}
          {saveError && <p className="text-sm text-danger" role="alert">{saveError}</p>}
        </div>
      </form>

      {/* Verification */}
      <section className="card mt-6 p-5" aria-label="Enrolment verification">
        <h2 className="flex items-center gap-2 text-lg font-bold text-ink">
          <ShieldCheck className="h-5 w-5 text-royal" aria-hidden /> Enrolment verification
        </h2>
        <p className="mt-1 text-sm text-muted">
          Verified students get a badge on their profile. Verification is a manual step: a moderator
          checks your request against your college enrolment — it is not instant.
        </p>

        {verification.isError ? (
          <p className="mt-3 text-sm text-danger" role="alert">
            Could not load your verification status.{' '}
            <button type="button" className="font-semibold text-royal hover:underline" onClick={() => verification.refetch()}>
              Try again
            </button>
          </p>
        ) : vStatus === 'approved' ? (
          <p className="mt-3 flex items-center gap-2 text-sm font-semibold text-green-700">
            <BadgeCheck className="h-5 w-5" aria-hidden /> Your enrolment is verified.
          </p>
        ) : vStatus === 'pending' ? (
          <p className="mt-3 flex items-center gap-2 text-sm font-semibold text-amber-700">
            <ShieldQuestion className="h-5 w-5" aria-hidden /> Your verification request is pending review.
          </p>
        ) : (
          <div className="mt-4 space-y-3">
            {vStatus === 'rejected' && (
              <p className="flex items-center gap-2 text-sm font-semibold text-danger">
                <ShieldAlert className="h-5 w-5" aria-hidden /> Your last verification request was rejected. You can request again.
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
            <Button onClick={requestVerification} disabled={requesting}>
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
        <Badge tone="outline">Your email address is never shown on your public profile.</Badge>
      </p>
    </div>
  )
}
