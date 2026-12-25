import { useMemo, useState, type ReactNode } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Controller, useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import {
  ArrowRight,
  Award,
  BadgeCheck,
  Bookmark,
  CalendarClock,
  CalendarCog,
  CalendarDays,
  ClipboardList,
  Compass,
  Eye,
  FileText,
  GraduationCap,
  History,
  ListChecks,
  MessageSquare,
  MessagesSquare,
  Pencil,
  Scale,
  Sparkles,
  Trash2,
  User,
  UserCheck,
  Users,
} from 'lucide-react'
import { api, ApiClientError } from '../lib/api'
import { apiAdmissions, APPLICATION_STATUS_LABELS } from '../lib/apiAdmissions'
import { mentoringApi } from '../lib/apiMentoring'
import { studentConnectApi } from '../lib/apiStudentConnect'
import { useAuth } from '../context/AuthContext'
import { USER_ROLES, type MyProfile } from '../lib/types'
import { clearRecentlyViewed, getRecentlyViewed } from '../lib/recentlyViewed'
import { setCompareIds } from '../lib/compare'
import { profileDisplayName, profileSummary } from '../components/ConnectButton'
import { useMyMentor } from '../lib/useMyProfile'
import { EmptyState } from '../components/EmptyState'
import { ErrorState } from '../components/ErrorState'
import { LoadingSkeleton, ListSkeleton } from '../components/LoadingSkeleton'
import { CollegeCard } from '../components/CollegeCard'
import { Button } from '../components/ui/button'
import { Input, Select } from '../components/ui/input'
import { Card, CardContent, CardHeader } from '../components/ui/card'
import { Badge } from '../components/ui/badge'

const profileSchema = z.object({
  full_name: z.string().min(2, 'Please enter your full name.'),
  role: z.enum(['student', 'current_student', 'alumni', 'parent']),
})

type ProfileValues = z.infer<typeof profileSchema>

/** Fields that make up the student-profile completion score, per member
 *  type. An aspiring student has no enrolled college, so they are scored
 *  on target college / exam instead — never penalised for a college_id
 *  they cannot have. Every item is a real field on the profile row. */
type CompletionField = { label: string; filled: (p: MyProfile) => boolean }
const COMMON_FIELDS: CompletionField[] = [
  { label: 'Full name', filled: (p) => !!p.full_name?.trim() },
  { label: 'Course', filled: (p) => !!p.course?.trim() },
  { label: 'Branch', filled: (p) => !!p.branch?.trim() },
  { label: 'Bio', filled: (p) => !!p.bio?.trim() },
  { label: 'Skills', filled: (p) => (p.skills?.length ?? 0) > 0 },
  { label: 'Interests', filled: (p) => (p.interests?.length ?? 0) > 0 },
  { label: 'Achievements', filled: (p) => !!p.achievements?.trim() },
  { label: 'Profile photo', filled: (p) => !!p.avatar_url?.trim() },
]
function completionFieldsFor(memberType: string | null | undefined): CompletionField[] {
  if (memberType === 'aspiring_student') {
    // Aspiring: only exam, admission year, course, target college and
    // interests count — no skills/branch/bio/photo penalty.
    return [
      { label: 'Target exam', filled: (p) => !!p.target_exam?.trim() },
      { label: 'Expected admission year', filled: (p) => p.expected_admission_year != null },
      { label: 'Course you want to join', filled: (p) => !!p.course?.trim() },
      { label: 'Target college', filled: (p) => !!p.target_college_id },
      { label: 'Interests', filled: (p) => (p.interests?.length ?? 0) > 0 },
    ]
  }
  if (memberType === 'passed_out' || memberType === 'alumni') {
    return [
      COMMON_FIELDS[0],
      { label: 'College you graduated from', filled: (p) => !!p.college_id },
      ...COMMON_FIELDS.slice(1),
      { label: 'Graduation year', filled: (p) => p.graduation_year != null },
      { label: 'Current position', filled: (p) => !!p.current_position?.trim() },
    ]
  }
  // current_student (and unknown — neutral labels, no assumption)
  return [
    COMMON_FIELDS[0],
    { label: 'Your college', filled: (p) => !!p.college_id },
    ...COMMON_FIELDS.slice(1),
    { label: 'Academic year', filled: (p) => p.academic_year != null },
    { label: 'Graduation year', filled: (p) => p.graduation_year != null },
  ]
}

/** Account role (auth metadata) → profile member type, for users who have
 *  not created a student profile yet. Parent / unknown → null. */
function memberTypeFromRole(role: string | null | undefined): string | null {
  if (role === 'student') return 'aspiring_student'
  if (role === 'current_student') return 'current_student'
  if (role === 'alumni') return 'passed_out'
  return null
}

const MEMBER_TYPE_LABELS: Record<string, string> = {
  aspiring_student: 'Aspiring student',
  current_student: 'Current student',
  passed_out: 'Passed out',
  alumni: 'Passed out',
}

const ACTIVE_APP_STATUSES = [
  'submitted',
  'payment_pending',
  'under_review',
  'documents_required',
  'shortlisted',
  'interview_scheduled',
  'offer_received',
]

function appTone(status: string): 'green' | 'red' | 'amber' | 'blue' {
  if (status === 'accepted' || status === 'offer_received') return 'green'
  if (status === 'rejected' || status === 'withdrawn') return 'red'
  if (status === 'payment_pending' || status === 'documents_required') return 'amber'
  return 'blue'
}

const fmtDate = (d: string) =>
  new Date(d).toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric' })

/** Small link-list card used for the Dashboard's navigation groups. */
function LinkListCard({
  title,
  subtitle,
  links,
}: {
  title: string
  subtitle?: string
  links: { to: string; label: string; icon: ReactNode }[]
}) {
  return (
    <Card>
      <CardHeader title={title} subtitle={subtitle} />
      <CardContent>
        <div className="flex flex-col gap-2">
          {links.map((l) => (
            <Link key={l.to} to={l.to}>
              <Button variant="outline" size="sm" className="min-h-10 w-full justify-start text-left sm:min-h-8">
                {l.icon} {l.label}
              </Button>
            </Link>
          ))}
        </div>
      </CardContent>
    </Card>
  )
}


/**
 * Two levels, explained plainly: (1) normal profile — community,
 * networking and messaging, no verification needed; (2) Verified
 * Student — admin verifies the college ID, only then the student is
 * listed on their college's Student Connect page and can earn from
 * premium consultations. Shows the real application state.
 */
function EarnAsMentorCard({ memberType }: { memberType: string | null }) {
  const { mentor, mentorStatus, isLoading } = useMyMentor()
  if (memberType === 'aspiring_student' || memberType === 'passed_out' || isLoading) return null
  return (
    <Card>
      <CardHeader
        title="Earn as a Verified Student"
        subtitle="Your normal profile already works for community, networking and messaging — no verification needed for that. Verification is only for earning."
      />
      <CardContent>
        {mentorStatus === 'approved' ? (
          <>
            <p className="flex items-start gap-2 text-sm font-semibold text-green-700">
              <BadgeCheck className="mt-0.5 h-5 w-5 shrink-0" aria-hidden />
              You are a Verified Student{mentor?.college_name ? ` at ${mentor.college_name}` : ''} —
              listed on your college&apos;s Student Connect page.
            </p>
            <Link to="/student-connect/mentor" className="btn-primary mt-4 w-full">
              Mentor dashboard &amp; earnings
            </Link>
          </>
        ) : mentorStatus === 'pending' ? (
          <>
            <p className="text-sm leading-relaxed text-slate-700">
              <strong className="font-medium">Verification pending.</strong> Admin is checking your
              college ID. Until approved, your name does not appear in your college&apos;s Verified
              Student list and you cannot receive free-connect requests or premium bookings.
            </p>
            <Link to="/student-connect/apply" className="btn-secondary mt-4 w-full">
              View application status
            </Link>
          </>
        ) : mentorStatus === 'rejected' || mentorStatus === 'info_requested' ? (
          <>
            <p className="text-sm leading-relaxed text-slate-700">
              <strong className="font-medium">
                {mentorStatus === 'rejected' ? 'Application not approved.' : 'Admin needs more information.'}
              </strong>
              {mentor?.review_reason ? <> Reason: {mentor.review_reason}</> : null} Update your
              details and resubmit to get listed and start earning.
            </p>
            <Link to="/student-connect/apply" className="btn-primary mt-4 w-full">
              Update &amp; resubmit application
            </Link>
          </>
        ) : mentorStatus === 'suspended' ? (
          <p className="text-sm leading-relaxed text-slate-700">
            <strong className="font-medium">Verified Student account suspended.</strong> You are no
            longer listed{mentor?.review_reason ? <> — {mentor.review_reason}</> : null}. Only an
            admin can reinstate you.
          </p>
        ) : (
          <>
            <ol className="list-decimal space-y-1 pl-5 text-sm leading-relaxed text-slate-700">
              <li>Send a verification request with your college ID.</li>
              <li>Admin verifies that you study at your college.</li>
              <li>Your name appears in your college&apos;s Verified Student list — only then can aspirants reach you here, free connect or premium, and you earn from premium.</li>
            </ol>
            <Link to="/student-connect/apply" className="btn-primary mt-4 w-full">
              <BadgeCheck className="h-4 w-4" aria-hidden /> Become a Verified Student &amp; earn
            </Link>
          </>
        )}
      </CardContent>
    </Card>
  )
}

export function DashboardPage() {
  const { user, role, getToken, updateProfile } = useAuth()
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const [editing, setEditing] = useState(false)
  const [profileMsg, setProfileMsg] = useState<string | null>(null)
  const [recent, setRecent] = useState(getRecentlyViewed())

  const getAuthedToken = async () => getToken()

  const saved = useQuery({
    queryKey: ['saved'],
    queryFn: async () => {
      const token = await getAuthedToken()
      if (!token) return { data: [] as never[] }
      return api.listSaved(token)
    },
  })
  const comparisons = useQuery({
    queryKey: ['comparisons'],
    queryFn: async () => {
      const token = await getAuthedToken()
      if (!token) return { data: [] as never[] }
      return api.listComparisons(token)
    },
  })

  // Own student profile — 404 means "no profile yet", not an error.
  const myProfile = useQuery({
    queryKey: ['profile', 'me'],
    queryFn: async () => {
      const token = await getAuthedToken()
      if (!token) return null
      try {
        return await api.getMyProfile(token)
      } catch (e) {
        if (e instanceof ApiClientError && e.status === 404) return null
        throw e
      }
    },
    enabled: !!user,
  })

  const applications = useQuery({
    queryKey: ['applications', 'dashboard'],
    queryFn: async () => {
      const token = await getAuthedToken()
      if (!token) return { data: [], total: 0, page: 1, totalPages: 1 }
      return apiAdmissions.listApplications(token, { limit: 20 })
    },
    enabled: !!user,
  })

  const admissionInfo = useQuery({
    queryKey: ['admission-info', 'dashboard'],
    queryFn: () => apiAdmissions.listAdmissionInfo(undefined, 1, 100),
  })

  const collegesAll = useQuery({
    queryKey: ['colleges', 'all-for-dashboard'],
    queryFn: () => api.listColleges({ limit: 100 }),
    staleTime: 5 * 60_000,
  })

  const scholarships = useQuery({
    queryKey: ['scholarships', 'dashboard'],
    queryFn: () => api.listScholarships(),
  })

  const conversations = useQuery({
    queryKey: ['conversations'],
    queryFn: async () => {
      const token = await getAuthedToken()
      if (!token) return { data: [] as never[] }
      return api.listConversations(token)
    },
    enabled: !!user,
  })

  const scConsultations = useQuery({
    queryKey: ['sc-my-consultations'],
    queryFn: async () => {
      const token = await getAuthedToken()
      if (!token) return { data: [] as never[] }
      return studentConnectApi.myConsultations(token)
    },
    enabled: !!user,
    retry: false,
  })
  const scFreeRequests = useQuery({
    queryKey: ['sc-my-free-requests'],
    queryFn: async () => {
      const token = await getAuthedToken()
      if (!token) return { data: [] as never[] }
      return studentConnectApi.myFreeRequests(token)
    },
    enabled: !!user,
    retry: false,
  })
  const scSubscriptions = useQuery({
    queryKey: ['sc-my-subscriptions'],
    queryFn: async () => {
      const token = await getAuthedToken()
      if (!token) return { data: [] as never[] }
      return studentConnectApi.mySubscriptions(token)
    },
    enabled: !!user,
    retry: false,
  })

  const profile = myProfile.data ?? null
  const savedIdsKey = (saved.data?.data ?? []).map((c) => c.id).join(',')

  // Recommended colleges: same course as the profile first; popular
  // colleges when the profile has no course yet. Saved ones are excluded.
  const recommended = useQuery({
    queryKey: ['dashboard-recommended', profile?.course ?? null, savedIdsKey],
    queryFn: async () => {
      const savedIds = new Set((saved.data?.data ?? []).map((c) => c.id))
      if (profile?.course) {
        const res = await api.listColleges({ course: profile.course, limit: 6 })
        const filtered = res.data.filter((c) => !savedIds.has(c.id)).slice(0, 4)
        if (filtered.length > 0) return { data: filtered, basis: 'course' as const }
      }
      const res = await api.listColleges({ limit: 4, sort: 'nirf' })
      return { data: res.data.filter((c) => !savedIds.has(c.id)).slice(0, 4), basis: 'popular' as const }
    },
    enabled: !!user,
  })

  const recStudents = useQuery({
    queryKey: ['dashboard-students', profile?.member_type ?? null, profile?.college_id ?? null, profile?.target_college_id ?? null, profile?.course ?? null],
    queryFn: async () => {
      const res = await api.listStudents({
        college_id: (profile?.member_type === 'aspiring_student' ? profile?.target_college_id : profile?.college_id) ?? undefined,
        course: profile?.course ?? undefined,
        limit: 3,
      })
      return { ...res, data: res.data.filter((s) => s.user_id !== user?.id) }
    },
    enabled: !!user,
  })

  const recMentors = useQuery({
    queryKey: ['dashboard-mentors', profile?.branch ?? null, profile?.course ?? null],
    queryFn: () =>
      mentoringApi.listMentors({
        branch: profile?.branch ?? undefined,
        q: profile?.course ?? undefined,
        sort: 'rating',
        limit: 3,
      }),
    enabled: !!user,
  })

  const {
    register,
    handleSubmit,
    control,
    formState: { errors, isSubmitting },
  } = useForm<ProfileValues>({
    resolver: zodResolver(profileSchema),
    defaultValues: {
      full_name: (user?.user_metadata?.full_name as string | undefined) ?? '',
      role: role ?? 'student',
    },
  })

  const onSaveProfile = async (values: ProfileValues) => {
    setProfileMsg(null)
    const { error } = await updateProfile({ full_name: values.full_name, role: values.role })
    if (error) {
      setProfileMsg(error)
    } else {
      setProfileMsg('Profile updated.')
      setEditing(false)
    }
  }

  const deleteComparison = async (id: string) => {
    const token = await getToken()
    if (!token) return
    await api.deleteComparison(token, id)
    await queryClient.invalidateQueries({ queryKey: ['comparisons'] })
  }

  const unsave = async (collegeId: string) => {
    const token = await getToken()
    if (!token) return
    await api.unsaveCollege(token, collegeId)
    await queryClient.invalidateQueries({ queryKey: ['saved'] })
  }

  const openComparison = (ids: string[]) => {
    setCompareIds(ids)
    navigate('/compare')
  }

  const fullName = (user?.user_metadata?.full_name as string | undefined) ?? ''
  const memberType = profile?.member_type ?? memberTypeFromRole(role)
  const roleLabel =
    (memberType ? MEMBER_TYPE_LABELS[memberType] : undefined) ??
    USER_ROLES.find((r) => r.value === role)?.label ??
    'Not set'

  // --- Derived: profile completion -------------------------------------------
  const completion = useMemo(() => {
    const fields = completionFieldsFor(memberType)
    if (!profile) return { filled: 0, total: fields.length, pct: 0, missing: fields.map((f) => f.label) }
    const filledFields = fields.filter((f) => f.filled(profile))
    return {
      filled: filledFields.length,
      total: fields.length,
      pct: Math.round((filledFields.length / fields.length) * 100),
      missing: fields.filter((f) => !f.filled(profile)).map((f) => f.label),
    }
  }, [profile, memberType])

  // --- Derived: applications --------------------------------------------------
  const apps = applications.data?.data ?? []
  const activeApps = apps.filter((a) => ACTIVE_APP_STATUSES.includes(a.status))
  const draftApps = apps.filter((a) => a.status === 'draft')
  const decidedApps = apps.filter((a) => a.status === 'accepted' || a.status === 'rejected')
  const recentApps = [...apps]
    .sort((a, b) => (b.updated_at ?? b.created_at ?? '').localeCompare(a.updated_at ?? a.created_at ?? ''))
    .slice(0, 3)

  // --- Derived: admission deadlines -------------------------------------------
  const collegeById = useMemo(
    () => new Map((collegesAll.data?.data ?? []).map((c) => [c.id, c])),
    [collegesAll.data],
  )
  const today = useMemo(() => {
    const t = new Date()
    t.setHours(0, 0, 0, 0)
    return t
  }, [])
  const deadlines = useMemo(
    () =>
      (admissionInfo.data?.data ?? [])
        .filter((a) => a.application_deadline && new Date(a.application_deadline) >= today)
        .sort((a, b) => (a.application_deadline as string).localeCompare(b.application_deadline as string))
        .slice(0, 5),
    [admissionInfo.data, today],
  )

  // --- Derived: scholarships + messages ---------------------------------------
  const upcomingScholarships = useMemo(
    () =>
      (scholarships.data?.data ?? [])
        .filter((s) => s.deadline && new Date(s.deadline) >= today)
        .sort((a, b) => (a.deadline as string).localeCompare(b.deadline as string))
        .slice(0, 4),
    [scholarships.data, today],
  )
  const convos = conversations.data?.data ?? []
  const unreadTotal = convos.reduce((s, c) => s + (c.unread_count ?? 0), 0)
  const topConvos = [...convos]
    .sort((a, b) => (b.unread_count - a.unread_count) || (b.updated_at ?? '').localeCompare(a.updated_at ?? ''))
    .slice(0, 3)

  return (
    <div className="container-x py-8">
      <h1 className="page-title">Dashboard</h1>
      <p className="page-subtitle">Your saved colleges, applications, messages and recommendations — all from your real data.</p>

      <div className="mt-6 grid min-w-0 gap-5 lg:grid-cols-[320px_1fr]">
        {/* Left column */}
        <div className="min-w-0 space-y-5">
          <Card>
            <CardHeader
              title="Profile"
              action={
                <Button variant="ghost" size="sm" className="min-h-10 sm:min-h-8" onClick={() => setEditing((v) => !v)}>
                  <Pencil className="h-4 w-4" aria-hidden /> {editing ? 'Cancel' : 'Edit'}
                </Button>
              }
            />
            <CardContent>
              <div className="flex items-center gap-3">
                <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-navy text-white">
                  <User className="h-6 w-6" aria-hidden />
                </span>
                <div className="min-w-0 flex-1">
                  <p className="break-words font-bold text-slate-900">{fullName || 'No name set'}</p>
                  <p className="break-all text-sm text-slate-600">{user?.email}</p>
                  <Badge tone="navy" className="mt-1">{roleLabel}</Badge>
                </div>
              </div>
              {editing && (
                <form onSubmit={handleSubmit(onSaveProfile)} className="mt-5 space-y-3" noValidate>
                  <div>
                    <label htmlFor="profile-name" className="label">Full name</label>
                    <Input id="profile-name" {...register('full_name')} />
                    {errors.full_name && <p className="mt-1 text-sm text-danger">{errors.full_name.message}</p>}
                  </div>
                  <div>
                    <label htmlFor="profile-role" className="label">Role</label>
                    <Controller
                      name="role"
                      control={control}
                      render={({ field }) => (
                        <Select
                          id="profile-role"
                          value={field.value}
                          onChange={(e) => field.onChange(e.target.value)}
                          onBlur={field.onBlur}
                        >
                          {USER_ROLES.map((r) => (
                            <option key={r.value} value={r.value}>{r.label}</option>
                          ))}
                        </Select>
                      )}
                    />
                    {errors.role && <p className="mt-1 text-sm text-danger">{errors.role.message}</p>}
                  </div>
                  <Button type="submit" className="w-full sm:w-auto" disabled={isSubmitting}>
                    {isSubmitting ? 'Saving…' : 'Save profile'}
                  </Button>
                  {profileMsg && <p className="text-sm text-slate-600" role="status">{profileMsg}</p>}
                </form>
              )}
              {profileMsg && !editing && <p className="mt-3 text-sm text-slate-600" role="status">{profileMsg}</p>}
            </CardContent>
          </Card>

          {/* Profile completion — computed from the real profile fields */}
          <Card>
            <CardHeader title="Profile completion" subtitle="Complete your student profile to unlock personalised recommendations." />
            <CardContent>
              {myProfile.isPending ? (
                <LoadingSkeleton lines={3} />
              ) : myProfile.isError ? (
                <p className="text-sm text-danger">Could not load your profile right now.</p>
              ) : !profile ? (
                <>
                  <p className="text-sm text-slate-600">
                    {memberType === 'aspiring_student'
                      ? 'You have not created a student profile yet. Add the college you want admission in, the course you want to join and the exam you are preparing for, so College360 can recommend colleges, students and mentors for you.'
                      : memberType === 'passed_out'
                        ? 'You have not created a student profile yet. Add the college you graduated from, your course and interests so College360 can recommend colleges, students and mentors for you.'
                        : memberType === 'current_student'
                          ? 'You have not created a student profile yet. Add your college, course and interests so College360 can recommend colleges, students and mentors for you.'
                          : 'You have not created a student profile yet. First tell us whether you are an aspiring student, a current student or passed out — then add your course and interests so College360 can recommend colleges, students and mentors for you.'}
                  </p>
                  <Link to="/profile/edit" className="btn-primary mt-4 w-full">
                    Create your student profile
                  </Link>
                </>
              ) : (
                <>
                  <div className="flex items-center justify-between text-sm">
                    <span className="font-semibold text-slate-900">{completion.pct}% complete</span>
                    <span className="text-slate-600">
                      {completion.filled} of {completion.total} fields
                    </span>
                  </div>
                  <div
                    className="mt-2 h-2 overflow-hidden rounded-full bg-slate-200"
                    role="progressbar"
                    aria-valuenow={completion.pct}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-label="Profile completion"
                  >
                    <div className="h-full rounded-full bg-royal transition-all" style={{ width: `${completion.pct}%` }} />
                  </div>
                  {completion.missing.length > 0 ? (
                    <p className="mt-3 text-sm text-slate-600">
                      Still to add: {completion.missing.slice(0, 3).join(', ')}
                      {completion.missing.length > 3 ? ` and ${completion.missing.length - 3} more` : ''}.
                    </p>
                  ) : (
                    <p className="mt-3 text-sm font-medium text-green-700">Your profile is complete.</p>
                  )}
                  <Link to="/profile/edit" className="btn-secondary mt-4 w-full">
                    <Pencil className="h-4 w-4" aria-hidden /> Edit student profile
                  </Link>
                </>
              )}
            </CardContent>
          </Card>

          <LinkListCard
            title="Network"
            subtitle="Students, connections and messages."
            links={[
              { to: '/profile/edit', label: 'Edit my profile', icon: <Pencil className="h-4 w-4" aria-hidden /> },
              { to: '/network', label: 'Browse the student network', icon: <Users className="h-4 w-4" aria-hidden /> },
              { to: '/connections', label: 'My connections', icon: <UserCheck className="h-4 w-4" aria-hidden /> },
              { to: '/messages', label: 'Messages', icon: <MessageSquare className="h-4 w-4" aria-hidden /> },
              { to: '/community', label: 'Community', icon: <MessagesSquare className="h-4 w-4" aria-hidden /> },
            ]}
          />

          <LinkListCard
            title="Student Connect"
            subtitle="Verified students of real colleges."
            links={[
              { to: '/student-connect', label: 'Find a verified student', icon: <BadgeCheck className="h-4 w-4" aria-hidden /> },
              { to: '/student-connect/my', label: 'My bookings & requests', icon: <CalendarClock className="h-4 w-4" aria-hidden /> },
              // Mentor verification is only for currently enrolled students.
              ...(profile?.member_type === 'aspiring_student' || profile?.member_type === 'passed_out'
                ? []
                : [
                    { to: '/student-connect/apply', label: 'Become a Verified Student & earn', icon: <GraduationCap className="h-4 w-4" aria-hidden /> },
                    { to: '/student-connect/mentor', label: 'Mentor dashboard', icon: <UserCheck className="h-4 w-4" aria-hidden /> },
                  ]),
            ]}
          />

          <EarnAsMentorCard memberType={memberType} />

          <LinkListCard
            title="Your tools"
            subtitle="Mentoring, applications and more."
            links={[
              { to: '/mentors', label: 'Find a mentor', icon: <GraduationCap className="h-4 w-4" aria-hidden /> },
              { to: '/sessions', label: 'My sessions', icon: <CalendarClock className="h-4 w-4" aria-hidden /> },
              { to: '/applications', label: 'My applications', icon: <FileText className="h-4 w-4" aria-hidden /> },
              { to: '/counselling', label: 'Counselling tracker', icon: <ListChecks className="h-4 w-4" aria-hidden /> },
              { to: '/ai', label: 'AI assistant', icon: <Sparkles className="h-4 w-4" aria-hidden /> },
              { to: '/mentor/availability', label: 'Mentor availability', icon: <CalendarCog className="h-4 w-4" aria-hidden /> },
              { to: '/my-submissions', label: 'My college submissions', icon: <ClipboardList className="h-4 w-4" aria-hidden /> },
              { to: '/submit-college', label: 'Submit your college', icon: <GraduationCap className="h-4 w-4" aria-hidden /> },
              { to: '/claim-college', label: 'Claim a college', icon: <ListChecks className="h-4 w-4" aria-hidden /> },
            ]}
          />
        </div>

        {/* Right column */}
        <div className="min-w-0 space-y-5">
          {/* Verified Student Connect — real bookings/requests/minutes */}
          <section aria-label="Student Connect">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
              <h2 className="section-title flex items-center gap-2">
                <BadgeCheck className="h-5 w-5 text-royal" aria-hidden /> Student Connect
              </h2>
              <Link to="/student-connect/my" className="shrink-0 py-1 text-sm font-medium text-royal hover:underline sm:py-0">
                Open →
              </Link>
            </div>
            {scConsultations.isPending || scFreeRequests.isPending || scSubscriptions.isPending ? (
              <LoadingSkeleton lines={3} />
            ) : scConsultations.isError && scFreeRequests.isError ? (
              <ErrorState
                error={scConsultations.error}
                onRetry={() => { void scConsultations.refetch(); void scFreeRequests.refetch() }}
                title="Could not load Student Connect"
              />
            ) : (
              <Card>
                <CardContent>
                  <dl className="grid grid-cols-3 gap-2 text-center sm:gap-3">
                    <div>
                      <dt className="break-words text-[11px] leading-tight text-muted sm:text-xs">Active bookings</dt>
                      <dd className="mt-1 text-xl font-extrabold text-ink">
                        {(scConsultations.data?.data ?? []).filter((c) =>
                          ['payment_pending', 'confirmed', 'mentor_notified', 'accepted', 'contact_pending', 'consultation_started', 'sla_breached', 'refund_pending'].includes(c.status),
                        ).length}
                      </dd>
                    </div>
                    <div>
                      <dt className="break-words text-[11px] leading-tight text-muted sm:text-xs">Free requests waiting</dt>
                      <dd className="mt-1 text-xl font-extrabold text-ink">
                        {(scFreeRequests.data?.data ?? []).filter((r) => r.status === 'pending').length}
                      </dd>
                    </div>
                    <div>
                      <dt className="break-words text-[11px] leading-tight text-muted sm:text-xs">Subscription minutes</dt>
                      <dd className="mt-1 text-xl font-extrabold text-ink">
                        {(scSubscriptions.data?.data ?? [])
                          .filter((sub) => sub.status === 'active')
                          .reduce((n, sub) => n + sub.minutes_remaining, 0)}
                      </dd>
                    </div>
                  </dl>
                  <p className="mt-3 text-sm text-slate-600">
                    Talk to a verified current student — free connect has no guaranteed response;
                    premium bookings carry a response deadline shown before you pay.
                  </p>
                  <div className="mt-3 flex flex-wrap gap-2">
                    <Link to="/student-connect" className="btn-primary flex-1 sm:flex-none">Find a verified student</Link>
                    <Link to="/student-connect/my" className="btn-secondary flex-1 sm:flex-none">My Student Connect</Link>
                  </div>
                </CardContent>
              </Card>
            )}
          </section>

          {/* Application tracking summary — real applications only */}
          <section aria-label="Application tracking">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
              <h2 className="section-title flex items-center gap-2">
                <ClipboardList className="h-5 w-5 text-royal" aria-hidden /> Application tracking
              </h2>
              <Link to="/applications" className="shrink-0 py-1 text-sm font-medium text-royal hover:underline sm:py-0">
                View all →
              </Link>
            </div>
            {applications.isPending ? (
              <LoadingSkeleton lines={3} />
            ) : applications.isError ? (
              <ErrorState error={applications.error} onRetry={() => applications.refetch()} title="Could not load applications" />
            ) : apps.length === 0 ? (
              <EmptyState
                title="No applications yet"
                description="Applications you start from the Admissions centre will be tracked here, with their real status at each step."
                icon={<FileText className="h-6 w-6" aria-hidden />}
                action={<Link to="/admissions" className="btn-primary">Open the Admissions centre</Link>}
              />
            ) : (
              <Card>
                <CardContent>
                  <div className="flex flex-wrap gap-2" aria-label="Application summary">
                    <Badge tone="blue">{activeApps.length} in progress</Badge>
                    <Badge tone="outline">{draftApps.length} draft{draftApps.length === 1 ? '' : 's'}</Badge>
                    <Badge tone="green">{decidedApps.filter((a) => a.status === 'accepted').length} accepted</Badge>
                    <Badge tone="red">{decidedApps.filter((a) => a.status === 'rejected').length} rejected</Badge>
                  </div>
                  <ul className="mt-4 space-y-3">
                    {recentApps.map((a) => (
                      <li key={a.id} className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-3 first:border-0 first:pt-0">
                        <div className="min-w-0 flex-1 basis-48">
                          <Link to={`/applications/${a.id}`} className="font-medium text-slate-900 hover:text-royal">
                            {a.college_name ?? 'College application'}
                          </Link>
                          <p className="break-all text-sm text-slate-600">
                            {a.course_name ?? 'Course not listed'} · {a.application_number}
                          </p>
                        </div>
                        <Badge tone={appTone(a.status)}>
                          {APPLICATION_STATUS_LABELS[a.status] ?? a.status}
                        </Badge>
                      </li>
                    ))}
                  </ul>
                </CardContent>
              </Card>
            )}
          </section>

          {/* Upcoming admission deadlines — real admission_information rows */}
          <section aria-label="Upcoming admission deadlines">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
              <h2 className="section-title flex items-center gap-2">
                <CalendarDays className="h-5 w-5 text-royal" aria-hidden /> Upcoming admission deadlines
              </h2>
              <Link to="/admissions" className="shrink-0 py-1 text-sm font-medium text-royal hover:underline sm:py-0">
                Admissions centre →
              </Link>
            </div>
            {admissionInfo.isPending || collegesAll.isPending ? (
              <ListSkeleton rows={2} />
            ) : admissionInfo.isError ? (
              <ErrorState error={admissionInfo.error} onRetry={() => admissionInfo.refetch()} title="Could not load deadlines" />
            ) : deadlines.length === 0 ? (
              <EmptyState
                title="No upcoming deadlines listed"
                description="No college has published an upcoming application deadline here yet. Deadlines appear here as colleges publish them."
                icon={<CalendarDays className="h-6 w-6" aria-hidden />}
              />
            ) : (
              <Card>
                <CardContent>
                  <ul className="space-y-3">
                    {deadlines.map((d) => {
                      const college = collegeById.get(d.college_id)
                      return (
                        <li key={d.id} className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-3 first:border-0 first:pt-0">
                          <div className="min-w-0 flex-1 basis-48">
                            {college ? (
                              <Link to={`/colleges/${college.slug}`} className="font-medium text-slate-900 hover:text-royal">
                                {college.name}
                              </Link>
                            ) : (
                              <span className="font-medium text-slate-900">College application</span>
                            )}
                            <p className="text-sm text-slate-600">
                              {d.application_fee > 0 ? `Application fee ₹${d.application_fee.toLocaleString('en-IN')}` : 'No application fee listed'}
                              {d.academic_year ? ` · ${d.academic_year}` : ''}
                            </p>
                          </div>
                          <Badge tone="amber">
                            <CalendarDays className="h-3 w-3" aria-hidden />
                            {fmtDate(d.application_deadline as string)}
                          </Badge>
                        </li>
                      )
                    })}
                  </ul>
                </CardContent>
              </Card>
            )}
          </section>

          {/* Recommended colleges */}
          <section aria-label="Recommended colleges">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
              <h2 className="section-title flex items-center gap-2">
                <Compass className="h-5 w-5 text-royal" aria-hidden /> Recommended for you
              </h2>
              <Link to="/explore" className="shrink-0 py-1 text-sm font-medium text-royal hover:underline sm:py-0">
                Explore all →
              </Link>
            </div>
            {recommended.isPending ? (
              <div className="grid gap-5 sm:grid-cols-2">
                <LoadingSkeleton lines={4} />
                <LoadingSkeleton lines={4} />
              </div>
            ) : recommended.isError ? (
              <ErrorState error={recommended.error} onRetry={() => recommended.refetch()} title="Could not load recommendations" />
            ) : recommended.data.data.length === 0 ? (
              <EmptyState
                title="No recommendations yet"
                description="Complete your student profile with a course, and recommendations will appear here."
                icon={<Compass className="h-6 w-6" aria-hidden />}
                action={<Link to="/profile/edit" className="btn-primary">Complete your profile</Link>}
              />
            ) : (
              <>
                <p className="mb-3 text-sm text-slate-600">
                  {recommended.data.basis === 'course' && profile?.course
                    ? profile.member_type === 'aspiring_student' ? `Because you want to join ${profile.course}.` : `Because your profile lists ${profile.course}.`
                    : memberType === 'aspiring_student' ? 'Popular colleges to explore — add the course you want to join for personalised picks.' : 'Popular colleges to explore — add a course to your profile for personalised picks.'}
                </p>
                <div className="grid gap-5 sm:grid-cols-2">
                  {recommended.data.data.map((c) => (
                    <CollegeCard key={c.id} college={c} />
                  ))}
                </div>
              </>
            )}
          </section>

          {/* Saved colleges */}
          <section aria-label="Saved colleges">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
              <h2 className="section-title flex items-center gap-2">
                <Bookmark className="h-5 w-5 text-royal" aria-hidden /> Saved colleges
              </h2>
              <Link to="/saved" className="shrink-0 py-1 text-sm font-medium text-royal hover:underline sm:py-0">View all →</Link>
            </div>
            {saved.isPending ? (
              <LoadingSkeleton lines={4} />
            ) : saved.isError ? (
              <ErrorState error={saved.error} onRetry={() => saved.refetch()} title="Could not load saved colleges" />
            ) : saved.data.data.length === 0 ? (
              <EmptyState
                title="No saved colleges yet"
                description="Tap the bookmark icon on any college to save it here."
                action={<Link to="/explore" className="btn-primary">Explore colleges</Link>}
              />
            ) : (
              <div className="grid gap-5 sm:grid-cols-2">
                {saved.data.data.slice(0, 4).map((c) => (
                  <CollegeCard key={c.id} college={c} saved onToggleSave={() => unsave(c.id)} />
                ))}
              </div>
            )}
          </section>

          {/* Messages — real unread count */}
          <section aria-label="Messages">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
              <h2 className="section-title flex items-center gap-2">
                <MessageSquare className="h-5 w-5 text-royal" aria-hidden /> Messages
                {unreadTotal > 0 && <Badge tone="red">{unreadTotal} unread</Badge>}
              </h2>
              <Link to="/messages" className="shrink-0 py-1 text-sm font-medium text-royal hover:underline sm:py-0">
                Open messages →
              </Link>
            </div>
            {conversations.isPending ? (
              <ListSkeleton rows={2} />
            ) : conversations.isError ? (
              <ErrorState error={conversations.error} onRetry={() => conversations.refetch()} title="Could not load messages" />
            ) : convos.length === 0 ? (
              <EmptyState
                title="No messages yet"
                description="Messages from students you connect with will appear here."
                icon={<MessageSquare className="h-6 w-6" aria-hidden />}
                action={<Link to="/network" className="btn-primary">Find students to connect with</Link>}
              />
            ) : (
              <Card>
                <CardContent>
                  <ul className="space-y-3">
                    {topConvos.map((conv) => (
                      <li key={conv.id} className="border-t border-slate-100 pt-3 first:border-0 first:pt-0">
                        <Link to={`/messages/${conv.id}`} className="flex items-center justify-between gap-3 py-1">
                          <span className="min-w-0 flex-1">
                            <span className="block truncate font-medium text-slate-900">
                              {profileDisplayName(conv.other_participant)}
                            </span>
                            <span className="block truncate text-sm text-slate-600">
                              {conv.last_message?.body ??
                                (conv.last_message?.media_type === 'image'
                                  ? 'Photo'
                                  : conv.last_message?.media_type === 'video'
                                    ? 'Video'
                                    : 'No messages yet')}
                            </span>
                          </span>
                          {conv.unread_count > 0 && (
                            <Badge tone="red" className="shrink-0">{conv.unread_count} new</Badge>
                          )}
                        </Link>
                      </li>
                    ))}
                  </ul>
                </CardContent>
              </Card>
            )}
          </section>

          {/* Recommended students & mentors — real rows only */}
          <section aria-label="Recommended students and mentors">
            <h2 className="section-title mb-3 flex items-center gap-2">
              <Users className="h-5 w-5 text-royal" aria-hidden /> People you may want to meet
            </h2>
            <div className="grid gap-5 lg:grid-cols-2">
              <Card>
                <CardHeader title="Students" subtitle={
                    profile?.member_type === 'aspiring_student' && profile?.target_college_id
                      ? 'From the college you want admission in.'
                      : profile?.college_id
                        ? profile.member_type === 'passed_out'
                          ? 'From the college you graduated from.'
                          : 'From your college and course.'
                        : 'Students on College360.'
                  } />
                <CardContent>
                  {recStudents.isPending ? (
                    <LoadingSkeleton lines={3} />
                  ) : recStudents.isError ? (
                    <p className="text-sm text-danger">Could not load students right now.</p>
                  ) : recStudents.data.data.length === 0 ? (
                    <p className="text-sm text-slate-600">No matching student profiles yet.</p>
                  ) : (
                    <ul className="space-y-3">
                      {recStudents.data.data.map((s) => (
                        <li key={s.user_id}>
                          <Link to={`/network/${s.user_id}`} className="font-medium text-slate-900 hover:text-royal">
                            {profileDisplayName(s)}
                          </Link>
                          <p className="break-words text-sm text-slate-600">{profileSummary(s) || 'College360 member'}</p>
                        </li>
                      ))}
                    </ul>
                  )}
                  <Link to="/network" className="mt-4 inline-flex min-h-10 items-center gap-1 text-sm font-medium text-royal hover:underline sm:min-h-0">
                    Browse the network <ArrowRight className="h-4 w-4" aria-hidden />
                  </Link>
                </CardContent>
              </Card>
              <Card>
                <CardHeader title="Mentors" subtitle={profile?.course ? `Mentors in ${profile.course}.` : 'Top-rated mentors.'} />
                <CardContent>
                  {recMentors.isPending ? (
                    <LoadingSkeleton lines={3} />
                  ) : recMentors.isError ? (
                    <p className="text-sm text-danger">Could not load mentors right now.</p>
                  ) : recMentors.data.data.length === 0 ? (
                    <p className="text-sm text-slate-600">No matching mentors yet.</p>
                  ) : (
                    <ul className="space-y-3">
                      {recMentors.data.data.map((m) => (
                        <li key={m.user_id}>
                          <Link to={`/mentors/${m.user_id}`} className="font-medium text-slate-900 hover:text-royal">
                            {profileDisplayName(m.profile)}
                          </Link>
                          <p className="text-sm text-slate-600">
                            {m.college_name ?? 'College not listed'}
                            {m.rating_avg != null ? ` · ${m.rating_avg.toFixed(1)} / 5` : ''}
                          </p>
                        </li>
                      ))}
                    </ul>
                  )}
                  <Link to="/mentors" className="mt-4 inline-flex min-h-10 items-center gap-1 text-sm font-medium text-royal hover:underline sm:min-h-0">
                    Find a mentor <ArrowRight className="h-4 w-4" aria-hidden />
                  </Link>
                </CardContent>
              </Card>
            </div>
          </section>

          {/* Scholarships with upcoming deadlines */}
          <section aria-label="Scholarships">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
              <h2 className="section-title flex items-center gap-2">
                <Award className="h-5 w-5 text-royal" aria-hidden /> Scholarships closing soon
              </h2>
              <Link to="/scholarships" className="shrink-0 py-1 text-sm font-medium text-royal hover:underline sm:py-0">
                All scholarships →
              </Link>
            </div>
            {scholarships.isPending ? (
              <ListSkeleton rows={2} />
            ) : scholarships.isError ? (
              <ErrorState error={scholarships.error} onRetry={() => scholarships.refetch()} title="Could not load scholarships" />
            ) : upcomingScholarships.length === 0 ? (
              <EmptyState
                title="No upcoming scholarship deadlines"
                description="No scholarships with a future deadline are listed right now."
                icon={<Award className="h-6 w-6" aria-hidden />}
                action={<Link to="/scholarships/tools" className="btn-primary">Check eligibility</Link>}
              />
            ) : (
              <Card>
                <CardContent>
                  <ul className="space-y-3">
                    {upcomingScholarships.map((s) => (
                      <li key={s.id} className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-3 first:border-0 first:pt-0">
                        <div className="min-w-0 flex-1 basis-48">
                          <Link to={`/scholarships/${s.id}`} className="font-medium text-slate-900 hover:text-royal">
                            {s.name}
                          </Link>
                          <p className="text-sm text-slate-600">{s.provider ?? 'Provider not listed'}</p>
                        </div>
                        <Badge tone="amber">
                          <CalendarDays className="h-3 w-3" aria-hidden />
                          {fmtDate(s.deadline as string)}
                        </Badge>
                      </li>
                    ))}
                  </ul>
                </CardContent>
              </Card>
            )}
          </section>

          {/* Recently viewed — local browser history only */}
          <section aria-label="Recently viewed colleges">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
              <h2 className="section-title flex items-center gap-2">
                <History className="h-5 w-5 text-royal" aria-hidden /> Recently viewed
              </h2>
              {recent.length > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    clearRecentlyViewed()
                    setRecent([])
                  }}
                  className="min-h-10 shrink-0 rounded px-2 text-sm font-medium text-royal hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 sm:min-h-0 sm:px-0"
                >
                  Clear
                </button>
              )}
            </div>
            {recent.length === 0 ? (
              <EmptyState
                title="Nothing viewed recently"
                description="Colleges you open are remembered in this browser only, and shown here for quick access."
                icon={<Eye className="h-6 w-6" aria-hidden />}
                action={<Link to="/explore" className="btn-primary">Explore colleges</Link>}
              />
            ) : (
              <Card>
                <CardContent>
                  <ul className="space-y-3">
                    {recent.map((c) => (
                      <li key={c.slug} className="border-t border-slate-100 pt-3 first:border-0 first:pt-0">
                        <Link to={`/colleges/${c.slug}`} className="font-medium text-slate-900 hover:text-royal">
                          {c.name}
                        </Link>
                        <p className="text-sm text-slate-600">{c.city}, {c.state}</p>
                      </li>
                    ))}
                  </ul>
                </CardContent>
              </Card>
            )}
          </section>

          {/* My comparisons */}
          <section aria-label="My comparisons">
            <h2 className="section-title mb-3 flex items-center gap-2">
              <Scale className="h-5 w-5 text-royal" aria-hidden /> My comparisons
            </h2>
            {comparisons.isPending ? (
              <LoadingSkeleton lines={3} />
            ) : comparisons.isError ? (
              <ErrorState error={comparisons.error} onRetry={() => comparisons.refetch()} title="Could not load comparisons" />
            ) : comparisons.data.data.length === 0 ? (
              <EmptyState
                title="No saved comparisons yet"
                description="Save a comparison from the Compare page and it will appear here."
                action={<Link to="/compare" className="btn-primary">Go to Compare</Link>}
              />
            ) : (
              <div className="space-y-3">
                {comparisons.data.data.map((comp) => (
                  <div key={comp.id} className="card flex flex-wrap items-center justify-between gap-3 p-4">
                    <div className="min-w-0 flex-1 basis-40">
                      <p className="break-words font-semibold text-slate-900">{comp.name}</p>
                      <p className="text-sm text-slate-600">{comp.college_ids.length} colleges</p>
                    </div>
                    <div className="flex gap-2">
                      <Button variant="outline" size="sm" className="min-h-10 sm:min-h-8" onClick={() => openComparison(comp.college_ids)}>
                        Open
                      </Button>
                      <Button variant="ghost" size="sm" className="min-h-10 min-w-10 sm:min-h-8 sm:min-w-0" onClick={() => deleteComparison(comp.id)} aria-label={`Delete comparison ${comp.name}`}>
                        <Trash2 className="h-4 w-4 text-danger" aria-hidden />
                      </Button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      </div>
    </div>
  )
}
