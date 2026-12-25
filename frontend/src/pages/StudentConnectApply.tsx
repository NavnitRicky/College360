// /student-connect/apply — mentor onboarding + application status +
// profile management. ID document goes to the private
// student-connect-documents bucket (honest 503 until admin creates it).
import { useEffect, useState } from 'react'
import { OptionSelect } from '../components/OptionSelect'
import { BRANCH_OPTIONS, COURSE_OPTIONS, SPECIALIZATION_OPTIONS, graduationYearOptions } from '../lib/options'
import { Link, useSearchParams } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { BadgeCheck, CheckCircle2, Loader2, ShieldCheck, TriangleAlert } from 'lucide-react'
import { ApiClientError } from '../lib/api'
import {
  formatDateTime,
  studentConnectApi,
  uploadStudentConnectDocument,
  type AvailabilityStatus,
  type ScMentorFull,
  type SubmissionDocument,
} from '../lib/apiStudentConnect'
import { useAuth } from '../context/AuthContext'
import { useMyProfile } from '../lib/useMyProfile'
import { DocumentList, DocumentUploader } from '../components/ApprovalWidgets'
import { ErrorState } from '../components/ErrorState'
import { LoadingSkeleton } from '../components/LoadingSkeleton'
import { Button } from '../components/ui/button'
import { Input, Select, Textarea } from '../components/ui/input'
import {
  AvailabilityEditor,
  AvailabilityPill,
  CollegePicker,
  VerificationStatusPill,
  type PickedCollege,
} from '../components/StudentConnectWidgets'

const splitList = (v: string) =>
  v.split(',').map((x) => x.trim()).filter(Boolean)

export function StudentConnectApplyPage() {
  const { user, getToken } = useAuth()
  const { profile: myProfile, memberType, notEnrolled, isLoading: profileLoading } = useMyProfile()
  const [params] = useSearchParams()
  const queryClient = useQueryClient()
  const [notice, setNotice] = useState<string | null>(null)

  const me = useQuery({
    queryKey: ['sc-my-mentor'],
    queryFn: async (): Promise<ScMentorFull | null> => {
      const token = await getToken()
      if (!token) return null
      try {
        return await studentConnectApi.myMentor(token)
      } catch (e) {
        if (e instanceof ApiClientError && e.status === 404) return null
        throw e
      }
    },
    enabled: !!user,
    retry: false,
  })

  const tokenOrThrow = async () => {
    const token = await getToken()
    if (!token) throw new ApiClientError('Please log in again.', 401)
    return token
  }

  const availabilityMutation = useMutation({
    mutationFn: async (slots: { day_of_week: number; start_time: string; end_time: string }[]) =>
      studentConnectApi.setAvailability(await tokenOrThrow(), slots),
    onSuccess: async () => {
      setNotice('Availability saved.')
      await queryClient.invalidateQueries({ queryKey: ['sc-my-mentor'] })
    },
    onError: (e) => setNotice(e instanceof Error ? e.message : 'Could not save availability.'),
  })
  const statusMutation = useMutation({
    mutationFn: async (status: AvailabilityStatus) =>
      studentConnectApi.setAvailabilityStatus(await tokenOrThrow(), status),
    onSuccess: async () => {
      setNotice('Availability status updated.')
      await queryClient.invalidateQueries({ queryKey: ['sc-my-mentor'] })
    },
    onError: (e) => setNotice(e instanceof Error ? e.message : 'Could not update availability status.'),
  })

  if (me.isPending || profileLoading) {
    return (
      <div className="container-x py-8">
        <LoadingSkeleton lines={6} />
      </div>
    )
  }
  if (me.isError) {
    return (
      <div className="container-x py-8">
        <ErrorState error={me.error} onRetry={() => me.refetch()} title="Could not load your mentor application" />
      </div>
    )
  }

  const mentor = me.data
  const status = mentor?.verification_status

  // Aspiring / passed-out users are never offered mentor verification:
  // only currently enrolled students can be Verified Student mentors.
  // (Backend enforces the same rule with 403 on apply.)
  if (notEnrolled && !mentor) {
    return (
      <div className="container-x py-8">
        <p className="eyebrow">Verified Student Connect</p>
        <h1 className="page-title mt-1">Verification is for current students</h1>
        <section className="card mt-6 max-w-3xl p-4 sm:p-5" aria-labelledby="sc-not-enrolled-title">
          <h2 id="sc-not-enrolled-title" className="section-title flex items-center gap-2">
            <ShieldCheck className="h-5 w-5 text-royal" aria-hidden />{' '}
            {memberType === 'aspiring_student'
              ? 'You do not need to get verified'
              : 'Passed-out students cannot become mentors'}
          </h2>
          <p className="mt-2 text-sm leading-relaxed text-slate-700">
            {memberType === 'aspiring_student' ? (
              <>
                Your profile says you are an <strong className="font-medium">aspiring student</strong>{' '}
                preparing for admission. Verified Student mentors are students{' '}
                <strong className="font-medium">currently enrolled</strong> at a college whose
                college ID admin has checked — that verification is for them, not for you. Your
                action is to connect with them: message a verified student for free, or book a
                premium consultation.
              </>
            ) : (
              <>
                Your profile says you have <strong className="font-medium">passed out</strong>.
                Verified Student mentors must be <strong className="font-medium">currently
                enrolled</strong> students, so mentor verification does not apply to you. You can
                still connect with verified students of any college.
              </>
            )}
          </p>
          <p className="mt-2 text-sm leading-relaxed text-slate-700">
            If this is wrong and you are currently enrolled at a college, update your member type
            in your profile first, then come back here.
          </p>
          <div className="mt-4 flex flex-wrap gap-2 [&>*]:flex-1 sm:[&>*]:flex-none">
            <Link to="/student-connect" className="btn-primary">
              Connect with verified students
            </Link>
            <Link to="/profile/edit" className="btn-secondary">
              Update my profile
            </Link>
          </div>
        </section>
      </div>
    )
  }

  return (
    <div className="container-x py-8">
      <p className="eyebrow">Verified Student Connect</p>
      <h1 className="page-title mt-1">
        {mentor ? 'Your mentor application' : 'Become a verified student mentor'}
      </h1>
      <p className="page-subtitle max-w-3xl">
        Help aspirants choose your college with honest, first-hand answers. Admin verifies your
        college ID before you are listed — your email, phone, registration number and documents are
        never shown publicly.
      </p>

      {notice && (
        <p className="mt-4 rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-700" role="status">
          {notice}
        </p>
      )}

      {mentor && (
        <section className="card mt-6 p-4 sm:p-5" aria-labelledby="mentor-status-title">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 id="mentor-status-title" className="section-title flex items-center gap-2">
              <ShieldCheck className="h-5 w-5 text-royal" aria-hidden /> Verification status
            </h2>
            <div className="flex flex-wrap gap-2">
              <VerificationStatusPill status={status} />
              {status === 'approved' && <AvailabilityPill status={mentor.availability_status} />}
            </div>
          </div>
          <div className="mt-3 text-sm leading-relaxed text-slate-700">
            {status === 'pending' && (
              <p>
                Your application is waiting for admin verification. You are not listed publicly yet.
                You can update your details below while you wait.
              </p>
            )}
            {status === 'approved' && (
              <p>
                You are a verified student mentor{mentor.college_name ? ` at ${mentor.college_name}` : ''}.
                Students can find you on your college&apos;s Student Connect page. Manage your profile
                and availability below, and handle bookings in the{' '}
                <Link to="/student-connect/mentor" className="font-medium text-royal hover:underline">
                  mentor dashboard
                </Link>
                . Changing your college or registration number sends your profile back for
                re-verification.
              </p>
            )}
            {status === 'rejected' && (
              <p>
                Your application was not approved.
                {mentor.review_reason ? <> Reason: <strong className="font-medium">{mentor.review_reason}</strong></> : null}{' '}
                Update your details and documents below, then resubmit.
              </p>
            )}
            {status === 'info_requested' && (
              <p>
                Admin needs more information before verifying you.
                {mentor.review_reason ? <> They asked: <strong className="font-medium">{mentor.review_reason}</strong></> : null}{' '}
                Update your application below (re-upload documents if asked) and resubmit.
              </p>
            )}
            {status === 'suspended' && (
              <p>
                Your mentor account is suspended and you are no longer listed.
                {mentor.review_reason ? <> Reason: <strong className="font-medium">{mentor.review_reason}</strong></> : null}{' '}
                Only an admin can reinstate you — please contact support if you believe this is a mistake.
              </p>
            )}
            {mentor.reviewed_at && (
              <p className="mt-1 text-xs text-muted">Last reviewed {formatDateTime(mentor.reviewed_at)}</p>
            )}
          </div>
          {mentor.documents.length > 0 && (
            <div className="mt-4">
              <h3 className="text-sm font-medium text-ink">Documents on file</h3>
              <div className="mt-1.5">
                <DocumentList documents={mentor.documents} />
              </div>
            </div>
          )}
          {mentor.events && mentor.events.length > 0 && (
            <div className="mt-4">
              <h3 className="text-sm font-medium text-ink">History</h3>
              <ul className="mt-1.5 space-y-1 text-sm text-slate-600">
                {mentor.events.slice(0, 8).map((ev) => (
                  <li key={ev.id}>
                    {formatDateTime(ev.created_at)} — {ev.action.replace(/_/g, ' ')}
                    {ev.reason ? `: ${ev.reason}` : ''}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </section>
      )}

      {notEnrolled && mentor && (
        <p className="mt-6 flex max-w-3xl items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-sm leading-relaxed text-amber-900" role="status">
          <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
          <span>
            Your profile now says you are{' '}
            {memberType === 'aspiring_student' ? 'an aspiring student' : 'passed out'}, so your
            mentor application cannot be updated — Verified Student mentors must be currently
            enrolled students. If this is wrong, fix your member type in your profile.
          </span>
        </p>
      )}

      {!notEnrolled &&
        myProfile?.college_id &&
        params.get('collegeId') &&
        myProfile.college_id !== params.get('collegeId') && (
          <p className="mt-6 flex max-w-3xl items-start gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm leading-relaxed text-slate-700" role="status">
            <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-royal" aria-hidden />
            <span>
              You can only apply as a mentor for the college you study at
              {myProfile.college_name ? (
                <> (<strong className="font-medium">{myProfile.college_name}</strong>)</>
              ) : null}
              , not for {params.get('name') ?? 'another college'}. Your college is prefilled below.
            </span>
          </p>
        )}

      {status !== 'suspended' && !notEnrolled && (
        <MentorApplicationForm
          key={mentor?.id ?? 'new'}
          mentor={mentor}
          initialCollege={
            // Mentor verification is only for your own enrolled college:
            // if your profile college differs from the college you came
            // from, prefill your own college instead.
            myProfile?.college_id && params.get('collegeId') && myProfile.college_id !== params.get('collegeId')
              ? { id: myProfile.college_id, name: myProfile.college_name ?? 'Your college', slug: '' }
              : params.get('collegeId') && params.get('name')
                ? {
                    id: params.get('collegeId') as string,
                    name: params.get('name') as string,
                    slug: params.get('slug') ?? '',
                    city: params.get('city') ?? undefined,
                    state: params.get('state') ?? undefined,
                  }
                : myProfile?.college_id
                  ? { id: myProfile.college_id, name: myProfile.college_name ?? 'Your college', slug: '' }
                  : null
          }
          onSaved={async (msg) => {
            setNotice(msg)
            await queryClient.invalidateQueries({ queryKey: ['sc-my-mentor'] })
          }}
        />
      )}

      {mentor && (status === 'approved' || status === 'pending') && (
        <section className="card mt-6 p-4 sm:p-5" aria-labelledby="mentor-availability-title">
          <h2 id="mentor-availability-title" className="section-title">Availability</h2>
          <p className="section-subtitle">
            Your status shows on your mentor card. Weekly slots help students know when you usually reply.
          </p>
          <div className="mt-4 w-full sm:max-w-xs">
            <label htmlFor="availability-status" className="label">Availability status</label>
            <Select
              id="availability-status"
              value={mentor.availability_status}
              disabled={statusMutation.isPending}
              onChange={(e) => statusMutation.mutate(e.target.value as AvailabilityStatus)}
            >
              <option value="available">Available now</option>
              <option value="busy">Busy</option>
              <option value="offline">Offline</option>
            </Select>
          </div>
          <div className="mt-5">
            <AvailabilityEditor
              initial={mentor.availability}
              busy={availabilityMutation.isPending}
              onSave={(slots) => availabilityMutation.mutate(slots)}
            />
          </div>
        </section>
      )}
    </div>
  )
}

function MentorApplicationForm({
  mentor,
  initialCollege,
  onSaved,
}: {
  mentor: ScMentorFull | null
  initialCollege: PickedCollege | null
  onSaved: (message: string) => Promise<void>
}) {
  const { user, getToken } = useAuth()
  const [college, setCollege] = useState<PickedCollege | null>(
    mentor?.college_id
      ? { id: mentor.college_id, name: mentor.college_name ?? 'Your college', slug: '' }
      : initialCollege,
  )
  const [form, setForm] = useState({
    full_name: mentor?.full_name ?? (user?.user_metadata?.full_name as string | undefined) ?? '',
    photo_url: mentor?.photo_url ?? '',
    email: mentor?.email ?? user?.email ?? '',
    phone: mentor?.phone ?? '',
    registration_number: mentor?.registration_number ?? '',
    course: mentor?.course ?? '',
    branch: mentor?.branch ?? '',
    specialization: mentor?.specialization ?? '',
    current_year: mentor?.current_year ? String(mentor.current_year) : '',
    graduation_year: mentor?.graduation_year ? String(mentor.graduation_year) : '',
    expertise: (mentor?.expertise ?? []).join(', '),
    languages: (mentor?.languages ?? []).join(', '),
    intro: mentor?.intro ?? '',
    free_connect_enabled: mentor?.free_connect_enabled ?? true,
    premium_enabled: mentor?.premium_enabled ?? true,
  })
  const [documents, setDocuments] = useState<SubmissionDocument[]>(
    (mentor?.documents ?? []).map((d) => ({ name: d.name, storage_path: d.storage_path })),
  )
  const [unresolved, setUnresolved] = useState(0)
  const [error, setError] = useState<string | null>(null)
  const [saved, setSaved] = useState(false)

  useEffect(() => {
    if (!mentor && initialCollege) setCollege(initialCollege)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const set = (patch: Partial<typeof form>) => setForm((f) => ({ ...f, ...patch }))

  const mutation = useMutation({
    mutationFn: async () => {
      const token = await getToken()
      if (!token) throw new ApiClientError('Please log in again to submit your application.', 401)
      if (!college) throw new Error('Please choose your college.')
      return studentConnectApi.applyAsMentor(token, {
        college_id: college.id,
        full_name: form.full_name.trim(),
        photo_url: form.photo_url.trim() || null,
        email: form.email.trim(),
        phone: form.phone.trim(),
        registration_number: form.registration_number.trim(),
        course: form.course.trim(),
        branch: form.branch.trim(),
        specialization: form.specialization.trim() || null,
        current_year: Number(form.current_year),
        graduation_year: Number(form.graduation_year),
        expertise: splitList(form.expertise),
        languages: splitList(form.languages),
        intro: form.intro.trim() || null,
        documents: documents.map((d) => ({ name: d.name, storage_path: d.storage_path })),
        free_connect_enabled: form.free_connect_enabled,
        premium_enabled: form.premium_enabled,
      })
    },
    onSuccess: async (savedMentor) => {
      setSaved(true)
      setError(null)
      await onSaved(
        savedMentor.verification_status === 'approved'
          ? 'Profile updated. You remain a verified mentor.'
          : 'Application saved and sent for admin verification. You will be notified when it is reviewed.',
      )
    },
    onError: (e) =>
      setError(e instanceof Error ? e.message : 'Could not save your application. Please try again.'),
  })

  const validate = (): string | null => {
    if (!college) return 'Please choose your college.'
    if (!form.full_name.trim()) return 'Please enter your full name.'
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.email.trim())) return 'Please enter a valid email address.'
    if (form.phone.trim().length < 5) return 'Please enter your phone number.'
    if (!form.registration_number.trim()) return 'Please enter your college registration / roll number.'
    if (!form.course.trim() || !form.branch.trim()) return 'Please enter your course and branch/department.'
    const year = Number(form.current_year)
    if (!Number.isInteger(year) || year < 1 || year > 6) return 'Current year must be between 1 and 6.'
    const grad = Number(form.graduation_year)
    if (!Number.isInteger(grad) || grad < 2000 || grad > 2100) return 'Please enter a valid graduation year.'
    if (form.photo_url.trim() && !/^https?:\/\//i.test(form.photo_url.trim()))
      return 'Photo URL must start with http:// or https:// — or leave it blank.'
    if (documents.length === 0)
      return 'Please upload your college ID document — admin cannot verify you without it.'
    if (unresolved > 0) return 'Please wait for document uploads to finish, or remove failed files.'
    return null
  }

  return (
    <form
      className="card mt-6 p-4 sm:p-5"
      onSubmit={(e) => {
        e.preventDefault()
        const problem = validate()
        setError(problem)
        setSaved(false)
        if (!problem && !mutation.isPending) mutation.mutate()
      }}
    >
      <h2 className="section-title flex items-center gap-2">
        <BadgeCheck className="h-5 w-5 text-royal" aria-hidden />
        {mentor ? 'Update your application / profile' : 'Mentor application'}
      </h2>
      <p className="section-subtitle">
        Fields marked * are required. Public fields: name, photo, college, course, branch,
        specialization, year, expertise, languages and intro.
      </p>

      <div className="mt-5 grid gap-4 sm:grid-cols-2">
        <div>
          <label htmlFor="mentor-name" className="label">Full name *</label>
          <Input id="mentor-name" value={form.full_name} onChange={(e) => set({ full_name: e.target.value })} required maxLength={200} autoComplete="name" />
        </div>
        <div>
          <label htmlFor="mentor-photo" className="label">Photo URL (optional)</label>
          <Input id="mentor-photo" value={form.photo_url} onChange={(e) => set({ photo_url: e.target.value })} placeholder="https://…" inputMode="url" />
          {form.photo_url.trim() && /^https?:\/\//i.test(form.photo_url.trim()) && (
            <img
              src={form.photo_url.trim()}
              alt="Your mentor profile photo preview"
              className="mt-2 h-16 w-16 rounded-full object-cover"
              onError={(e) => {
                ;(e.currentTarget as HTMLImageElement).style.display = 'none'
              }}
            />
          )}
        </div>
        <div>
          <label htmlFor="mentor-email" className="label">Email * (private)</label>
          <Input id="mentor-email" type="email" value={form.email} onChange={(e) => set({ email: e.target.value })} required autoComplete="email" />
        </div>
        <div>
          <label htmlFor="mentor-phone" className="label">Phone * (private)</label>
          <Input id="mentor-phone" type="tel" value={form.phone} onChange={(e) => set({ phone: e.target.value })} required autoComplete="tel" />
        </div>
        <div className="sm:col-span-2">
          <CollegePicker value={college} onChange={setCollege} label="Your college *" />
        </div>
        <div>
          <label htmlFor="mentor-reg" className="label">Registration / roll number * (private)</label>
          <Input id="mentor-reg" value={form.registration_number} onChange={(e) => set({ registration_number: e.target.value })} required maxLength={100} />
        </div>
        <div>
          <label htmlFor="mentor-course" className="label">Course *</label>
          <OptionSelect id="mentor-course" value={form.course} onChange={(v) => set({ course: v })} options={COURSE_OPTIONS} placeholder="Select course" />
        </div>
        <div>
          <label htmlFor="mentor-branch" className="label">Branch / department *</label>
          <OptionSelect id="mentor-branch" value={form.branch} onChange={(v) => set({ branch: v })} options={BRANCH_OPTIONS} placeholder="Select branch" />
        </div>
        <div>
          <label htmlFor="mentor-spec" className="label">Specialization (optional)</label>
          <OptionSelect id="mentor-spec" value={form.specialization} onChange={(v) => set({ specialization: v })} options={SPECIALIZATION_OPTIONS} placeholder="Select specialization" />
        </div>
        <div>
          <label htmlFor="mentor-year" className="label">Current year *</label>
          <Select id="mentor-year" value={form.current_year} onChange={(e) => set({ current_year: e.target.value })} required>
            <option value="">Select year</option>
            {[1, 2, 3, 4, 5, 6].map((y) => (
              <option key={y} value={y}>Year {y}</option>
            ))}
          </Select>
        </div>
        <div>
          <label htmlFor="mentor-grad" className="label">Graduation year *</label>
          <OptionSelect id="mentor-grad" value={form.graduation_year} onChange={(v) => set({ graduation_year: v })} options={graduationYearOptions()} placeholder="Select graduation year" allowOther={false} />
        </div>
        <div>
          <label htmlFor="mentor-expertise" className="label">Expertise (comma separated)</label>
          <Input id="mentor-expertise" value={form.expertise} onChange={(e) => set({ expertise: e.target.value })} placeholder="Placements, Hostel life, Coding clubs" />
        </div>
        <div>
          <label htmlFor="mentor-languages" className="label">Languages (comma separated)</label>
          <Input id="mentor-languages" value={form.languages} onChange={(e) => set({ languages: e.target.value })} placeholder="English, Hindi" />
        </div>
        <div className="sm:col-span-2">
          <label htmlFor="mentor-intro" className="label">Intro (optional)</label>
          <Textarea id="mentor-intro" value={form.intro} onChange={(e) => set({ intro: e.target.value })} rows={4} maxLength={2000} placeholder="Tell aspirants who you are and what you can help with…" />
          <p className="mt-1 text-xs text-muted">{form.intro.length}/2000 characters</p>
        </div>
      </div>

      <div className="mt-5">
        <DocumentUploader
          value={documents}
          onChange={setDocuments}
          getToken={getToken}
          onUnresolvedChange={setUnresolved}
          label="College ID document * (private)"
          hint="PDF, JPG or PNG, up to 10 MB. Upload your college ID card (front, and back if it shows your registration number). Only you and admin can see it — it is stored in a private bucket and never shown publicly."
          uploadFn={uploadStudentConnectDocument}
          optional={false}
        />
      </div>

      <fieldset className="mt-5">
        <legend className="label">What do you want to accept?</legend>
        <div className="space-y-2 text-sm text-slate-700">
          <label className="flex items-start gap-2">
            <input
              type="checkbox"
              checked={form.free_connect_enabled}
              onChange={(e) => set({ free_connect_enabled: e.target.checked })}
              className="mt-0.5 h-4 w-4 accent-[#1E2A78]"
            />
            <span>Free connect requests <span className="text-muted">(no guaranteed response expected)</span></span>
          </label>
          <label className="flex items-start gap-2">
            <input
              type="checkbox"
              checked={form.premium_enabled}
              onChange={(e) => set({ premium_enabled: e.target.checked })}
              className="mt-0.5 h-4 w-4 accent-[#1E2A78]"
            />
            <span>
              Premium consultations{' '}
              <span className="text-muted">(paid; you must start within the admin-set deadline)</span>
            </span>
          </label>
        </div>
      </fieldset>

      {error && (
        <p className="mt-4 flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-900" role="alert">
          <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden /> {error}
        </p>
      )}
      {saved && !error && (
        <p className="mt-4 flex items-start gap-2 rounded-xl border border-green-200 bg-green-50 px-3 py-2 text-sm text-green-900" role="status">
          <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden /> Saved. Your status is shown above.
        </p>
      )}

      <div className="mt-5 flex flex-wrap gap-2 [&>*]:flex-1 sm:[&>*]:flex-none">
        <Button type="submit" disabled={mutation.isPending || unresolved > 0}>
          {mutation.isPending ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : null}
          {mentor
            ? mentor.verification_status === 'approved'
              ? 'Save profile'
              : 'Resubmit application'
            : 'Submit application for verification'}
        </Button>
        <Link to="/student-connect" className="btn-secondary">Back to Student Connect</Link>
      </div>
    </form>
  )
}
