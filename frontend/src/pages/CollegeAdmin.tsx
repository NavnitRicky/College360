// /college-admin/:collegeId — college admin dashboard (Phase 5, §25).
// Sections: Overview, Profile, Courses & Fees, Applications, Reviews,
// Events, Analytics. All data comes from the real admin API; a caller
// who is not a college admin for this college sees the honest 403 state
// returned by the API instead of any dashboard content.
import { useEffect, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Controller, useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import {
  BarChart3,
  BookOpen,
  Building2,
  CalendarDays,
  ClipboardList,
  LayoutDashboard,
  MessageSquare,
  ShieldAlert,
  ShieldCheck,
  Star,
  Trash2,
} from 'lucide-react'
import { api, ApiClientError } from '../lib/api'
import { humanizeStatus } from '../lib/labels'
import { adminApi, APPLICATION_NEXT, APPLICATION_STATUSES, type CollegeCourseLink } from '../lib/apiAdmin'
import { useAuth } from '../context/AuthContext'
import { EmptyState } from '../components/EmptyState'
import { ErrorState } from '../components/ErrorState'
import { LoadingSkeleton } from '../components/LoadingSkeleton'
import { Pagination } from '../components/Pagination'
import { Button } from '../components/ui/button'
import { Input, Select, Textarea } from '../components/ui/input'
import { Card, CardContent, CardHeader } from '../components/ui/card'
import { Badge } from '../components/ui/badge'

type Tab = 'overview' | 'profile' | 'courses' | 'applications' | 'reviews' | 'events' | 'analytics'

const TABS: Array<{ id: Tab; label: string; icon: typeof LayoutDashboard }> = [
  { id: 'overview', label: 'Overview', icon: LayoutDashboard },
  { id: 'profile', label: 'Profile', icon: Building2 },
  { id: 'courses', label: 'Courses & Fees', icon: BookOpen },
  { id: 'applications', label: 'Applications', icon: ClipboardList },
  { id: 'reviews', label: 'Reviews', icon: MessageSquare },
  { id: 'events', label: 'Events', icon: CalendarDays },
  { id: 'analytics', label: 'Analytics', icon: BarChart3 },
]

function statusTone(status: string): 'green' | 'amber' | 'red' | 'blue' | 'default' {
  if (['accepted', 'approved', 'officially_verified'].includes(status)) return 'green'
  if (['rejected'].includes(status)) return 'red'
  if (['under_review', 'shortlisted', 'interview_scheduled', 'offer_received', 'pending'].includes(status)) return 'amber'
  if (['submitted', 'documents_required'].includes(status)) return 'blue'
  return 'default'
}

function TableWrap({ children }: { children: React.ReactNode }) {
  return <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">{children}</div>
}

function Stat({ label, value }: { label: string; value: string | number }) {
  return (
    <Card>
      <CardContent>
        <p className="text-sm text-muted">{label}</p>
        <p className="mt-1 break-words text-2xl font-extrabold text-ink">{value}</p>
      </CardContent>
    </Card>
  )
}

// --- Profile form ------------------------------------------------------------
const profileSchema = z.object({
  description: z.string().max(5000).optional(),
  website: z.string().max(500).optional(),
  email: z.string().email('Enter a valid email.').max(200).optional().or(z.literal('')),
  phone: z.string().max(50).optional(),
  address: z.string().max(1000).optional(),
  hostel_available: z.boolean().optional(),
})

type ProfileValues = z.infer<typeof profileSchema>

// --- Event form --------------------------------------------------------------
const eventSchema = z.object({
  title: z.string().min(1, 'Title is required.').max(300),
  description: z.string().max(5000).optional(),
  event_type: z.string().max(100).optional(),
  event_date: z.string().optional(),
  location: z.string().max(500).optional(),
  registration_url: z.string().url('Enter a valid URL.').max(1000).optional().or(z.literal('')),
})

type EventValues = z.infer<typeof eventSchema>

// --- Add-course form ---------------------------------------------------------
const addCourseSchema = z.object({
  course_id: z.string().min(1, 'Choose a course.'),
  fees_annual: z.coerce.number().int().min(0).optional(),
  intake: z.coerce.number().int().min(0).optional(),
  tuition_annual: z.coerce.number().int().min(0).optional(),
})

type AddCourseValues = z.infer<typeof addCourseSchema>

// --- Application status form (one per row) ------------------------------------
const statusSchema = z.object({
  to_status: z.string().min(1, 'Choose a status.'),
  note: z.string().max(1000).optional(),
})

function ApplicationStatusForm({
  collegeId,
  applicationId,
  currentStatus,
}: {
  collegeId: string
  applicationId: string
  currentStatus: string
}) {
  const { getToken } = useAuth()
  const queryClient = useQueryClient()
  const [msg, setMsg] = useState<string | null>(null)
  const next = APPLICATION_NEXT[currentStatus] ?? []
  const { control, handleSubmit, formState: { isSubmitting } } = useForm<z.infer<typeof statusSchema>>({
    resolver: zodResolver(statusSchema),
    defaultValues: { to_status: '', note: '' },
  })
  const mutation = useMutation({
    mutationFn: async (values: z.infer<typeof statusSchema>) => {
      const token = await getToken()
      if (!token) throw new Error('Please log in again.')
      return adminApi.changeApplicationStatus(token, collegeId, applicationId, values.to_status, values.note || null)
    },
    onSuccess: async () => {
      setMsg('Status updated.')
      await queryClient.invalidateQueries({ queryKey: ['college-admin-applications', collegeId] })
      await queryClient.invalidateQueries({ queryKey: ['college-admin-overview', collegeId] })
    },
    onError: (e) => setMsg(e instanceof Error ? e.message : 'Could not update the status.'),
  })
  if (next.length === 0) return <span className="text-sm text-muted">No further actions</span>
  return (
    <form onSubmit={handleSubmit((v) => mutation.mutate(v))} className="flex flex-wrap items-center gap-2 [&>*]:basis-full sm:[&>*]:basis-auto">
      <Controller
        name="to_status"
        control={control}
        render={({ field }) => (
          <Select value={field.value} onChange={(e) => field.onChange(e.target.value)} onBlur={field.onBlur} aria-label="New status">
            <option value="">Change status…</option>
            {next.map((s) => (
              <option key={s} value={s}>{humanizeStatus(s)}</option>
            ))}
          </Select>
        )}
      />
      <Controller
        name="note"
        control={control}
        render={({ field }) => (
          <Input placeholder="Note (optional)" aria-label="Status change note" value={field.value ?? ''} onChange={field.onChange} onBlur={field.onBlur} />
        )}
      />
      <Button type="submit" size="sm" disabled={isSubmitting || mutation.isPending}>Apply</Button>
      {msg && <span className="text-xs text-muted" role="status">{msg}</span>}
    </form>
  )
}

// --- Review response form ------------------------------------------------------
function ReviewResponseForm({ collegeId, reviewId, existing }: { collegeId: string; reviewId: string; existing: string | null }) {
  const { getToken } = useAuth()
  const queryClient = useQueryClient()
  const [body, setBody] = useState(existing ?? '')
  const [msg, setMsg] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const submit = async () => {
    if (!body.trim()) return
    setBusy(true)
    setMsg(null)
    try {
      const token = await getToken()
      if (!token) throw new Error('Please log in again.')
      await adminApi.respondToReview(token, collegeId, reviewId, body.trim())
      setMsg('Response saved.')
      await queryClient.invalidateQueries({ queryKey: ['college-admin-reviews', collegeId] })
    } catch (e) {
      setMsg(e instanceof Error ? e.message : 'Could not save the response.')
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="mt-2 space-y-2">
      {existing && <p className="rounded-lg bg-navy-50 px-3 py-2 text-sm text-ink"><strong>College response:</strong> {existing}</p>}
      <Textarea value={body} onChange={(e) => setBody(e.target.value)} placeholder="Write the college's official response…" aria-label="College response" />
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" className="w-full sm:w-auto" onClick={submit} disabled={busy || !body.trim()}>{existing ? 'Update response' : 'Post response'}</Button>
        {msg && <span className="text-xs text-muted" role="status">{msg}</span>}
      </div>
    </div>
  )
}

// --- Main page -----------------------------------------------------------------
export function CollegeAdminPage() {
  const { collegeId = '' } = useParams<{ collegeId: string }>()
  const { user, getToken } = useAuth()
  const queryClient = useQueryClient()
  const [tab, setTab] = useState<Tab>('overview')
  const [appStatus, setAppStatus] = useState<string>('')
  const appFilterForm = useForm<{ status: string }>({ defaultValues: { status: '' } })
  const [appPage, setAppPage] = useState(1)
  const [reviewPage, setReviewPage] = useState(1)
  const [eventPage, setEventPage] = useState(1)
  const [editingCourse, setEditingCourse] = useState<CollegeCourseLink | null>(null)
  const [editFees, setEditFees] = useState('')
  const [editIntake, setEditIntake] = useState('')
  const [editTuition, setEditTuition] = useState('')
  const [actionMsg, setActionMsg] = useState<string | null>(null)

  const overview = useQuery({
    queryKey: ['college-admin-overview', collegeId],
    queryFn: async () => {
      const token = await getToken()
      if (!token) throw new Error('Please log in to view the college admin dashboard.')
      return adminApi.collegeOverview(token, collegeId)
    },
    enabled: Boolean(collegeId),
    retry: false,
  })

  const collegeDetail = useQuery({
    queryKey: ['college-admin-detail', overview.data?.college.slug],
    queryFn: () => api.getCollege(overview.data!.college.slug),
    enabled: Boolean(overview.data?.college.slug),
  })

  const courses = useQuery({
    queryKey: ['college-admin-courses', collegeId],
    queryFn: async () => {
      const token = await getToken()
      if (!token) throw new Error('Please log in again.')
      return adminApi.listCollegeCourses(token, collegeId)
    },
    enabled: Boolean(collegeId) && tab === 'courses',
  })

  const allCourses = useQuery({
    queryKey: ['admin-all-courses'],
    queryFn: () => api.listCourses(),
    enabled: tab === 'courses',
  })

  const applications = useQuery({
    queryKey: ['college-admin-applications', collegeId, appStatus, appPage],
    queryFn: async () => {
      const token = await getToken()
      if (!token) throw new Error('Please log in again.')
      return adminApi.listCollegeApplications(token, collegeId, { status: appStatus || undefined, page: appPage, limit: 10 })
    },
    enabled: Boolean(collegeId) && tab === 'applications',
  })

  const reviews = useQuery({
    queryKey: ['college-admin-reviews', collegeId, reviewPage],
    queryFn: async () => {
      const token = await getToken()
      if (!token) throw new Error('Please log in again.')
      return adminApi.listCollegeReviews(token, collegeId, reviewPage, 10)
    },
    enabled: Boolean(collegeId) && tab === 'reviews',
  })

  const events = useQuery({
    queryKey: ['college-admin-events', collegeId, eventPage],
    queryFn: async () => {
      const token = await getToken()
      if (!token) throw new Error('Please log in again.')
      return adminApi.listCollegeEvents(token, collegeId, eventPage, 10)
    },
    enabled: Boolean(collegeId) && tab === 'events',
  })

  const analytics = useQuery({
    queryKey: ['college-admin-analytics', collegeId],
    queryFn: async () => {
      const token = await getToken()
      if (!token) throw new Error('Please log in again.')
      return adminApi.collegeAnalytics(token, collegeId)
    },
    enabled: Boolean(collegeId) && tab === 'analytics',
  })

  const profileForm = useForm<ProfileValues>({
    resolver: zodResolver(profileSchema),
    defaultValues: { description: '', website: '', email: '', phone: '', address: '', hostel_available: false },
  })
  useEffect(() => {
    const d = collegeDetail.data
    if (d) {
      profileForm.reset({
        description: d.description ?? '',
        website: d.website ?? '',
        email: d.email ?? '',
        phone: d.phone ?? '',
        address: d.address ?? '',
        hostel_available: d.hostel_available ?? false,
      })
    }
    // Reset only when the loaded college changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [collegeDetail.data?.id])

  const eventForm = useForm<EventValues>({
    resolver: zodResolver(eventSchema),
    defaultValues: { title: '', description: '', event_type: '', event_date: '', location: '', registration_url: '' },
  })
  const addCourseForm = useForm<AddCourseValues>({
    resolver: zodResolver(addCourseSchema),
    defaultValues: { course_id: '', fees_annual: undefined, intake: undefined, tuition_annual: undefined },
  })

  const profileMutation = useMutation({
    mutationFn: async (values: ProfileValues) => {
      const token = await getToken()
      if (!token) throw new Error('Please log in again.')
      return adminApi.updateCollegeProfile(token, collegeId, {
        description: values.description || null,
        website: values.website || null,
        email: values.email || null,
        phone: values.phone || null,
        address: values.address || null,
        hostel_available: values.hostel_available,
      })
    },
    onSuccess: async () => {
      setActionMsg('Profile updated.')
      await queryClient.invalidateQueries({ queryKey: ['college-admin-detail'] })
    },
    onError: (e) => setActionMsg(e instanceof Error ? e.message : 'Could not update the profile.'),
  })

  const eventMutation = useMutation({
    mutationFn: async (values: EventValues) => {
      const token = await getToken()
      if (!token) throw new Error('Please log in again.')
      return adminApi.createCollegeEvent(token, collegeId, {
        title: values.title,
        description: values.description || null,
        event_type: values.event_type || null,
        event_date: values.event_date ? new Date(values.event_date).toISOString() : null,
        location: values.location || null,
        registration_url: values.registration_url || null,
      })
    },
    onSuccess: async () => {
      setActionMsg('Event created.')
      eventForm.reset()
      await queryClient.invalidateQueries({ queryKey: ['college-admin-events', collegeId] })
    },
    onError: (e) => setActionMsg(e instanceof Error ? e.message : 'Could not create the event.'),
  })

  const addCourseMutation = useMutation({
    mutationFn: async (values: AddCourseValues) => {
      const token = await getToken()
      if (!token) throw new Error('Please log in again.')
      return adminApi.addCollegeCourse(token, collegeId, {
        course_id: values.course_id,
        fees_annual: values.fees_annual ?? null,
        intake: values.intake ?? null,
        fees: values.tuition_annual !== undefined ? { tuition_annual: values.tuition_annual } : undefined,
      })
    },
    onSuccess: async () => {
      setActionMsg('Course added.')
      addCourseForm.reset()
      await queryClient.invalidateQueries({ queryKey: ['college-admin-courses', collegeId] })
    },
    onError: (e) => setActionMsg(e instanceof Error ? e.message : 'Could not add the course.'),
  })

  const deleteCourse = async (id: string) => {
    setActionMsg(null)
    try {
      const token = await getToken()
      if (!token) throw new Error('Please log in again.')
      await adminApi.deleteCollegeCourse(token, collegeId, id)
      setActionMsg('Course removed.')
      await queryClient.invalidateQueries({ queryKey: ['college-admin-courses', collegeId] })
    } catch (e) {
      setActionMsg(e instanceof Error ? e.message : 'Could not remove the course.')
    }
  }

  const deleteEvent = async (id: string) => {
    setActionMsg(null)
    try {
      const token = await getToken()
      if (!token) throw new Error('Please log in again.')
      await adminApi.deleteCollegeEvent(token, collegeId, id)
      setActionMsg('Event deleted.')
      await queryClient.invalidateQueries({ queryKey: ['college-admin-events', collegeId] })
    } catch (e) {
      setActionMsg(e instanceof Error ? e.message : 'Could not delete the event.')
    }
  }

  const saveCourseEdit = async () => {
    if (!editingCourse) return
    setActionMsg(null)
    try {
      const token = await getToken()
      if (!token) throw new Error('Please log in again.')
      await adminApi.updateCollegeCourse(token, collegeId, editingCourse.id, {
        fees_annual: editFees === '' ? null : Number(editFees),
        intake: editIntake === '' ? null : Number(editIntake),
        fees: editTuition === '' ? undefined : { tuition_annual: Number(editTuition) },
      })
      setActionMsg('Course updated.')
      setEditingCourse(null)
      await queryClient.invalidateQueries({ queryKey: ['college-admin-courses', collegeId] })
    } catch (e) {
      setActionMsg(e instanceof Error ? e.message : 'Could not update the course.')
    }
  }

  const requestVerification = async () => {
    setActionMsg(null)
    try {
      const token = await getToken()
      if (!token) throw new Error('Please log in again.')
      await adminApi.requestInstitutionVerification(token, collegeId, [])
      setActionMsg('Verification request submitted — it is now pending super admin review.')
      await queryClient.invalidateQueries({ queryKey: ['college-admin-overview', collegeId] })
    } catch (e) {
      setActionMsg(e instanceof Error ? e.message : 'Could not submit the verification request.')
    }
  }

  if (!user) {
    return (
      <div className="container-x py-8">
        <EmptyState
          title="Log in to manage your college"
          description="College admin pages need a signed-in account that is listed as an admin for this college."
          icon={<ShieldCheck className="h-6 w-6" aria-hidden />}
          action={<Link to="/login"><Button>Log in</Button></Link>}
        />
      </div>
    )
  }

  if (overview.isPending) {
    return (
      <div className="container-x py-8">
        <LoadingSkeleton lines={5} />
      </div>
    )
  }

  if (overview.isError) {
    const err = overview.error
    if (err instanceof ApiClientError && err.status === 403) {
      return (
        <div className="container-x py-8">
          <EmptyState
            title="You are not a college admin for this college"
            description="This dashboard is only available to admins listed for this college. If you should have access, ask a super admin to add you."
            icon={<ShieldAlert className="h-6 w-6" aria-hidden />}
            action={<Link to="/dashboard"><Button variant="outline">Back to dashboard</Button></Link>}
          />
        </div>
      )
    }
    return (
      <div className="container-x py-8">
        <ErrorState error={err} onRetry={() => overview.refetch()} title="Could not load the college admin dashboard" />
      </div>
    )
  }

  const college = overview.data.college
  const counts = overview.data.counts

  return (
    <div className="container-x py-8">
      <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-start sm:justify-between">
        <div className="min-w-0">
          <h1 className="break-words text-2xl font-bold tracking-tight text-slate-900">College admin — {college.name}</h1>
          <p className="mt-1 text-muted">
            Verification: <Badge tone={statusTone(college.verification_status)}>{humanizeStatus(college.verification_status)}</Badge>
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Link to={`/admin/colleges/${college.id}/edit`} className="btn-primary flex-1 sm:flex-none">Edit profile</Link>
          <Button variant="outline" className="flex-1 sm:flex-none" onClick={requestVerification}>Request institution verification</Button>
        </div>
      </div>
      {actionMsg && <p className="mt-3 text-sm text-muted" role="status">{actionMsg}</p>}

      <div className="-mx-1 mt-6 flex gap-2 overflow-x-auto px-1 pb-1 sm:mx-0 sm:flex-wrap sm:overflow-visible sm:px-0 sm:pb-0" role="tablist" aria-label="College admin sections">
        {TABS.map((t) => (
          <Button
            key={t.id}
            variant={tab === t.id ? 'primary' : 'outline'}
            size="sm"
            role="tab"
            aria-selected={tab === t.id}
            onClick={() => setTab(t.id)}
            className="shrink-0"
          >
            <t.icon className="h-4 w-4" aria-hidden /> {t.label}
          </Button>
        ))}
      </div>

      <div className="mt-6">
        {tab === 'overview' && (
          <div className="space-y-5">
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
              <Stat label="Courses" value={counts.courses} />
              <Stat label="Applications" value={counts.applications_available ? counts.applications : '—'} />
              <Stat label="Reviews" value={counts.reviews} />
              <Stat label="Events" value={counts.events} />
              <Stat label="Saved by users" value={counts.saved_by_users} />
            </div>
            {!counts.applications_available && (
              <p className="text-sm text-muted">Application counts are unavailable until the admissions tables are set up.</p>
            )}
            <Card>
              <CardHeader title="Latest applications" />
              <CardContent>
                {overview.data.latest_applications.length === 0 ? (
                  <EmptyState title="No applications yet" description="New applications to this college will appear here." />
                ) : (
                  <TableWrap>
                    <table className="w-full min-w-[520px] text-left text-sm">
                      <thead>
                        <tr className="border-b border-slate-100 text-muted">
                          <th className="px-4 py-3 font-medium">Application</th>
                          <th className="px-4 py-3 font-medium">Status</th>
                          <th className="px-4 py-3 font-medium">Received</th>
                        </tr>
                      </thead>
                      <tbody>
                        {overview.data.latest_applications.map((a) => (
                          <tr key={a.id} className="border-b border-slate-50">
                            <td className="px-4 py-3 font-mono text-xs">{a.id.slice(0, 8)}…</td>
                            <td className="px-4 py-3"><Badge tone={statusTone(a.status)}>{humanizeStatus(a.status)}</Badge></td>
                            <td className="px-4 py-3 text-muted">{a.created_at ? new Date(a.created_at).toLocaleDateString('en-IN') : '—'}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </TableWrap>
                )}
              </CardContent>
            </Card>
          </div>
        )}

        {tab === 'profile' && (
          <Card>
            <CardHeader title="College profile" subtitle="Only these fields can be edited here. Name, type and location are managed by the platform." />
            <CardContent>
              {collegeDetail.isPending ? (
                <LoadingSkeleton lines={4} />
              ) : collegeDetail.isError ? (
                <ErrorState error={collegeDetail.error} onRetry={() => collegeDetail.refetch()} title="Could not load the college profile" />
              ) : (
                <form onSubmit={profileForm.handleSubmit((v) => profileMutation.mutate(v))} className="space-y-4" noValidate>
                  <div>
                    <label htmlFor="ca-description" className="label">Description</label>
                    <Textarea id="ca-description" {...profileForm.register('description')} />
                  </div>
                  <div className="grid gap-4 sm:grid-cols-2">
                    <div>
                      <label htmlFor="ca-website" className="label">Website</label>
                      <Input id="ca-website" {...profileForm.register('website')} />
                    </div>
                    <div>
                      <label htmlFor="ca-email" className="label">Email</label>
                      <Input id="ca-email" type="email" {...profileForm.register('email')} />
                      {profileForm.formState.errors.email && <p className="mt-1 text-sm text-danger">{profileForm.formState.errors.email.message}</p>}
                    </div>
                    <div>
                      <label htmlFor="ca-phone" className="label">Phone</label>
                      <Input id="ca-phone" {...profileForm.register('phone')} />
                    </div>
                    <div>
                      <label htmlFor="ca-address" className="label">Address</label>
                      <Input id="ca-address" {...profileForm.register('address')} />
                    </div>
                  </div>
                  <label className="flex items-center gap-2 text-sm text-ink">
                    <input type="checkbox" {...profileForm.register('hostel_available')} /> Hostel available
                  </label>
                  <Button type="submit" disabled={profileMutation.isPending}>{profileMutation.isPending ? 'Saving…' : 'Save profile'}</Button>
                </form>
              )}
            </CardContent>
          </Card>
        )}

        {tab === 'courses' && (
          <div className="space-y-5">
            <Card>
              <CardHeader title="Add a course" subtitle="Link one of the catalogue courses to this college." />
              <CardContent>
                <form onSubmit={addCourseForm.handleSubmit((v) => addCourseMutation.mutate(v))} className="grid gap-4 sm:grid-cols-2" noValidate>
                  <div>
                    <label htmlFor="ca-course" className="label">Course</label>
                    <Controller
                      name="course_id"
                      control={addCourseForm.control}
                      render={({ field }) => (
                        <Select id="ca-course" value={field.value} onChange={(e) => field.onChange(e.target.value)} onBlur={field.onBlur}>
                          <option value="">Choose a course…</option>
                          {(allCourses.data?.data ?? []).map((c) => (
                            <option key={c.id} value={c.id}>{c.name}{c.degree ? ` (${c.degree})` : ''}</option>
                          ))}
                        </Select>
                      )}
                    />
                    {addCourseForm.formState.errors.course_id && <p className="mt-1 text-sm text-danger">{addCourseForm.formState.errors.course_id.message}</p>}
                  </div>
                  <div>
                    <label htmlFor="ca-fees" className="label">Annual fees (₹)</label>
                    <Input id="ca-fees" type="number" min={0} {...addCourseForm.register('fees_annual')} />
                  </div>
                  <div>
                    <label htmlFor="ca-intake" className="label">Intake</label>
                    <Input id="ca-intake" type="number" min={0} {...addCourseForm.register('intake')} />
                  </div>
                  <div>
                    <label htmlFor="ca-tuition" className="label">Tuition / year (₹)</label>
                    <Input id="ca-tuition" type="number" min={0} {...addCourseForm.register('tuition_annual')} />
                  </div>
                  <div className="sm:col-span-2">
                    <Button type="submit" disabled={addCourseMutation.isPending}>{addCourseMutation.isPending ? 'Adding…' : 'Add course'}</Button>
                  </div>
                </form>
              </CardContent>
            </Card>
            {courses.isPending ? (
              <LoadingSkeleton lines={4} />
            ) : courses.isError ? (
              <ErrorState error={courses.error} onRetry={() => courses.refetch()} title="Could not load courses" />
            ) : courses.data.data.length === 0 ? (
              <EmptyState title="No courses linked yet" description="Add a course above to list it for this college." />
            ) : (
              <TableWrap>
                <table className="w-full min-w-[640px] text-left text-sm">
                  <thead>
                    <tr className="border-b border-slate-100 text-muted">
                      <th className="px-4 py-3 font-medium">Course</th>
                      <th className="px-4 py-3 font-medium">Fees / year</th>
                      <th className="px-4 py-3 font-medium">Tuition / year</th>
                      <th className="px-4 py-3 font-medium">Intake</th>
                      <th className="px-4 py-3 font-medium">Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {courses.data.data.map((c) => (
                      <tr key={c.id} className="border-b border-slate-50 align-top">
                        <td className="px-4 py-3 font-semibold text-ink">{c.course?.name ?? c.course_id}</td>
                        <td className="px-4 py-3">{c.fees_annual !== null && c.fees_annual !== undefined ? `₹${c.fees_annual.toLocaleString('en-IN')}` : '—'}</td>
                        <td className="px-4 py-3">{c.fees?.tuition_annual ? `₹${c.fees.tuition_annual.toLocaleString('en-IN')}` : '—'}</td>
                        <td className="px-4 py-3">{c.intake ?? '—'}</td>
                        <td className="px-4 py-3">
                          <div className="flex flex-wrap gap-2">
                            <Button
                              variant="outline"
                              size="sm"
                              onClick={() => {
                                setEditingCourse(c)
                                setEditFees(c.fees_annual?.toString() ?? '')
                                setEditIntake(c.intake?.toString() ?? '')
                                setEditTuition(c.fees?.tuition_annual?.toString() ?? '')
                              }}
                            >
                              Edit
                            </Button>
                            <Button variant="ghost" size="sm" onClick={() => deleteCourse(c.id)} aria-label={`Remove ${c.course?.name ?? 'course'}`}>
                              <Trash2 className="h-4 w-4 text-danger" aria-hidden />
                            </Button>
                          </div>
                          {editingCourse?.id === c.id && (
                            <div className="mt-3 flex flex-wrap gap-2">
                              <Input value={editFees} onChange={(e) => setEditFees(e.target.value)} type="number" min={0} placeholder="Fees / year (₹)" aria-label="Fees per year" className="w-full min-w-0 sm:w-36" />
                              <Input value={editIntake} onChange={(e) => setEditIntake(e.target.value)} type="number" min={0} placeholder="Intake" aria-label="Intake" className="w-full min-w-0 sm:w-28" />
                              <Input value={editTuition} onChange={(e) => setEditTuition(e.target.value)} type="number" min={0} placeholder="Tuition / year (₹)" aria-label="Tuition per year" className="w-full min-w-0 sm:w-40" />
                              <Button size="sm" onClick={saveCourseEdit}>Save</Button>
                              <Button variant="ghost" size="sm" onClick={() => setEditingCourse(null)}>Cancel</Button>
                            </div>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </TableWrap>
            )}
          </div>
        )}

        {tab === 'applications' && (
          <Card>
            <CardHeader title="Applications" />
            <CardContent>
              <div className="mb-4 flex flex-col items-stretch gap-2 sm:flex-row sm:flex-wrap sm:items-center [&>select]:w-full sm:[&>select]:w-auto">
                <label htmlFor="ca-app-status" className="text-sm font-medium text-ink">Filter by status</label>
                <Controller
                  name="status"
                  control={appFilterForm.control}
                  render={({ field }) => (
                    <Select
                      id="ca-app-status"
                      value={field.value}
                      onChange={(e) => {
                        field.onChange(e.target.value)
                        setAppStatus(e.target.value)
                        setAppPage(1)
                      }}
                      onBlur={field.onBlur}
                    >
                      <option value="">All statuses</option>
                      {APPLICATION_STATUSES.map((s) => (
                        <option key={s} value={s}>{humanizeStatus(s)}</option>
                      ))}
                    </Select>
                  )}
                />
              </div>
              {applications.isPending ? (
                <LoadingSkeleton lines={4} />
              ) : applications.isError ? (
                <ErrorState error={applications.error} onRetry={() => applications.refetch()} title="Could not load applications" />
              ) : applications.data.data.length === 0 ? (
                <EmptyState title="No applications found" description={appStatus ? 'No applications with this status.' : 'No applications have been submitted to this college yet.'} />
              ) : (
                <>
                  <TableWrap>
                    <table className="w-full min-w-[680px] text-left text-sm">
                      <thead>
                        <tr className="border-b border-slate-100 text-muted">
                          <th className="px-4 py-3 font-medium">Application</th>
                          <th className="px-4 py-3 font-medium">Status</th>
                          <th className="px-4 py-3 font-medium">Received</th>
                          <th className="px-4 py-3 font-medium">Change status</th>
                        </tr>
                      </thead>
                      <tbody>
                        {applications.data.data.map((a) => (
                          <tr key={a.id} className="border-b border-slate-50 align-top">
                            <td className="px-4 py-3 font-mono text-xs">{a.id.slice(0, 8)}…</td>
                            <td className="px-4 py-3"><Badge tone={statusTone(a.status)}>{humanizeStatus(a.status)}</Badge></td>
                            <td className="px-4 py-3 text-muted">{a.created_at ? new Date(a.created_at).toLocaleDateString('en-IN') : '—'}</td>
                            <td className="px-4 py-3">
                              <ApplicationStatusForm collegeId={collegeId} applicationId={a.id} currentStatus={a.status} />
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </TableWrap>
                  <Pagination page={applications.data.page} totalPages={applications.data.totalPages} onPage={setAppPage} />
                </>
              )}
            </CardContent>
          </Card>
        )}

        {tab === 'reviews' && (
          <Card>
            <CardHeader title="Reviews" subtitle="Read reviews of this college and post an official response." />
            <CardContent>
              {reviews.isPending ? (
                <LoadingSkeleton lines={4} />
              ) : reviews.isError ? (
                <ErrorState error={reviews.error} onRetry={() => reviews.refetch()} title="Could not load reviews" />
              ) : reviews.data.data.length === 0 ? (
                <EmptyState title="No reviews yet" description="Reviews of this college will appear here." icon={<Star className="h-6 w-6" aria-hidden />} />
              ) : (
                <div className="space-y-5">
                  {reviews.data.data.map((r) => (
                    <div key={r.id} className="border-b border-slate-100 pb-5 last:border-0 last:pb-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="flex items-center gap-1 font-semibold text-ink">
                          <Star className="h-4 w-4 text-amber-500" aria-hidden /> {r.rating}/5
                        </span>
                        {r.title && <span className="font-semibold text-ink">{r.title}</span>}
                        <span className="text-xs text-muted">{r.created_at ? new Date(r.created_at).toLocaleDateString('en-IN') : ''}</span>
                      </div>
                      {r.body && <p className="mt-1 text-sm text-ink">{r.body}</p>}
                      <ReviewResponseForm collegeId={collegeId} reviewId={r.id} existing={r.college_response?.body ?? null} />
                    </div>
                  ))}
                  <Pagination page={reviews.data.page} totalPages={reviews.data.totalPages} onPage={setReviewPage} />
                </div>
              )}
            </CardContent>
          </Card>
        )}

        {tab === 'events' && (
          <div className="space-y-5">
            <Card>
              <CardHeader title="Create an event" />
              <CardContent>
                <form onSubmit={eventForm.handleSubmit((v) => eventMutation.mutate(v))} className="grid gap-4 sm:grid-cols-2" noValidate>
                  <div>
                    <label htmlFor="ca-event-title" className="label">Title</label>
                    <Input id="ca-event-title" {...eventForm.register('title')} />
                    {eventForm.formState.errors.title && <p className="mt-1 text-sm text-danger">{eventForm.formState.errors.title.message}</p>}
                  </div>
                  <div>
                    <label htmlFor="ca-event-type" className="label">Type</label>
                    <Input id="ca-event-type" placeholder="open_day, workshop, webinar…" {...eventForm.register('event_type')} />
                  </div>
                  <div>
                    <label htmlFor="ca-event-date" className="label">Date & time</label>
                    <Input id="ca-event-date" type="datetime-local" {...eventForm.register('event_date')} />
                  </div>
                  <div>
                    <label htmlFor="ca-event-location" className="label">Location</label>
                    <Input id="ca-event-location" {...eventForm.register('location')} />
                  </div>
                  <div className="sm:col-span-2">
                    <label htmlFor="ca-event-url" className="label">Registration URL</label>
                    <Input id="ca-event-url" {...eventForm.register('registration_url')} />
                    {eventForm.formState.errors.registration_url && <p className="mt-1 text-sm text-danger">{eventForm.formState.errors.registration_url.message}</p>}
                  </div>
                  <div className="sm:col-span-2">
                    <label htmlFor="ca-event-desc" className="label">Description</label>
                    <Textarea id="ca-event-desc" {...eventForm.register('description')} />
                  </div>
                  <div className="sm:col-span-2">
                    <Button type="submit" disabled={eventMutation.isPending}>{eventMutation.isPending ? 'Creating…' : 'Create event'}</Button>
                  </div>
                </form>
              </CardContent>
            </Card>
            {events.isPending ? (
              <LoadingSkeleton lines={3} />
            ) : events.isError ? (
              <ErrorState error={events.error} onRetry={() => events.refetch()} title="Could not load events" />
            ) : events.data.data.length === 0 ? (
              <EmptyState title="No events yet" description="Create an event above to publish it for this college." icon={<CalendarDays className="h-6 w-6" aria-hidden />} />
            ) : (
              <>
                <TableWrap>
                  <table className="w-full min-w-[560px] text-left text-sm">
                    <thead>
                      <tr className="border-b border-slate-100 text-muted">
                        <th className="px-4 py-3 font-medium">Event</th>
                        <th className="px-4 py-3 font-medium">Date</th>
                        <th className="px-4 py-3 font-medium">Location</th>
                        <th className="px-4 py-3 font-medium">Actions</th>
                      </tr>
                    </thead>
                    <tbody>
                      {events.data.data.map((e) => (
                        <tr key={e.id} className="border-b border-slate-50">
                          <td className="px-4 py-3 font-semibold text-ink">{e.title}</td>
                          <td className="px-4 py-3 text-muted">{e.event_date ? new Date(e.event_date).toLocaleString('en-IN') : '—'}</td>
                          <td className="px-4 py-3 text-muted">{e.location ?? '—'}</td>
                          <td className="px-4 py-3">
                            <Button variant="ghost" size="sm" onClick={() => deleteEvent(e.id)} aria-label={`Delete event ${e.title}`}>
                              <Trash2 className="h-4 w-4 text-danger" aria-hidden />
                            </Button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </TableWrap>
                <Pagination page={events.data.page} totalPages={events.data.totalPages} onPage={setEventPage} />
              </>
            )}
          </div>
        )}

        {tab === 'analytics' && (
          <div className="space-y-5">
            {analytics.isPending ? (
              <LoadingSkeleton lines={4} />
            ) : analytics.isError ? (
              <ErrorState error={analytics.error} onRetry={() => analytics.refetch()} title="Could not load analytics" />
            ) : (
              <>
                <div className="grid gap-4 sm:grid-cols-3">
                  <Stat label="Saved by users" value={analytics.data.saved_by_users} />
                  <Stat label="Reviews" value={analytics.data.reviews.count} />
                  <Stat label="Average rating" value={analytics.data.reviews.average_rating === null ? '—' : analytics.data.reviews.average_rating.toFixed(2)} />
                </div>
                <Card>
                  <CardHeader title="Applications by status" />
                  <CardContent>
                    {Object.keys(analytics.data.applications_by_status).length === 0 ? (
                      <EmptyState title="No application data" description={analytics.data.applications_available ? 'No applications yet.' : 'Application data is unavailable until the admissions tables are set up.'} />
                    ) : (
                      <div className="space-y-2">
                        {Object.entries(analytics.data.applications_by_status).map(([s, n]) => (
                          <div key={s} className="flex items-center justify-between gap-3 text-sm">
                            <span className="min-w-0 break-words text-ink">{humanizeStatus(s)}</span>
                            <Badge tone={statusTone(s)} className="shrink-0">{n}</Badge>
                          </div>
                        ))}
                      </div>
                    )}
                  </CardContent>
                </Card>
              </>
            )}
          </div>
        )}
      </div>
    </div>
  )
}
