// /admin — super admin dashboard (Phase 5, §26).
// Sections: Overview, Review queue (mandatory college approval), Claims
// (ownership), Users, Colleges, Verifications, Reports, Payments &
// Refunds, Audit log. Deep-linkable via ?tab=review / ?tab=claims. All data comes from the real admin
// API; a caller who is not a super admin sees an honest
// "not authorised" state instead of any dashboard content.
// Session hardening (see docs/admin-security.md): this page signs the
// user out after 30 minutes of inactivity, and surfaces a clear state
// when the server demands an MFA-verified session (403 mfa_required).
// Both are UX/hygiene only — authorisation is enforced server-side on
// every admin API call.
import { useEffect, useRef, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Controller, useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import {
  Building2,
  ClipboardCheck,
  CreditCard,
  Flag,
  KeyRound,
  LayoutDashboard,
  ListChecks,
  ScrollText,
  ShieldAlert,
  ShieldCheck,
  Users,
} from 'lucide-react'
import { ApiClientError } from '../lib/api'
import { humanizeStatus } from '../lib/labels'
import { adminApi, type AdminReportRow } from '../lib/apiAdmin'
import { useAuth } from '../context/AuthContext'
import { EmptyState } from '../components/EmptyState'
import { ErrorState } from '../components/ErrorState'
import { LoadingSkeleton } from '../components/LoadingSkeleton'
import { Pagination } from '../components/Pagination'
import { Button } from '../components/ui/button'
import { Input, Select } from '../components/ui/input'
import { Card, CardContent, CardHeader } from '../components/ui/card'
import { Badge } from '../components/ui/badge'
import { ClaimsTab, ReviewQueueTab } from '../components/AdminReviewQueue'
import { StudentConnectAdminTab } from '../components/StudentConnectAdmin'

type Tab =
  | 'overview'
  | 'review'
  | 'claims'
  | 'users'
  | 'colleges'
  | 'verifications'
  | 'reports'
  | 'payments'
  | 'student-connect'
  | 'audit'

const TABS: Array<{ id: Tab; label: string; icon: typeof LayoutDashboard }> = [
  { id: 'overview', label: 'Overview', icon: LayoutDashboard },
  { id: 'review', label: 'Review queue', icon: ClipboardCheck },
  { id: 'claims', label: 'Claims', icon: KeyRound },
  { id: 'users', label: 'Users', icon: Users },
  { id: 'colleges', label: 'Colleges', icon: Building2 },
  { id: 'verifications', label: 'Verifications', icon: ShieldCheck },
  { id: 'reports', label: 'Reports', icon: Flag },
  { id: 'payments', label: 'Payments & Refunds', icon: CreditCard },
  { id: 'student-connect', label: 'Student Connect Management', icon: Users },
  { id: 'audit', label: 'Audit log', icon: ScrollText },
]

/** Idle sign-out window for the super admin page only. */
const ADMIN_IDLE_TIMEOUT_MS = 30 * 60 * 1000
/** sessionStorage flag set when the idle timeout signs the user out. */
const ADMIN_IDLE_SIGNOUT_FLAG = 'college360:admin-idle-signout'

/**
 * True when the server refused admin access because the session is not
 * MFA-verified (backend: SUPER_ADMIN_REQUIRE_MFA=true requires a JWT
 * with aal=aal2, otherwise 403 with code `mfa_required`).
 * The API client (lib/api.ts, lib/apiAdmin.ts) only exposes the error
 * message and status on ApiClientError — the response body's `code`
 * field is discarded — so match on the message text, and also honour a
 * `code` property if the client ever starts exposing one.
 */
function isMfaRequiredError(err: unknown): boolean {
  if (!(err instanceof ApiClientError) || err.status !== 403) return false
  const code = (err as { code?: unknown }).code
  if (code === 'mfa_required') return true
  return /mfa_required|\bmfa\b|multi[- ]factor|two[- ]factor|authenticator|aal2/i.test(err.message)
}

function tone(status: string): 'green' | 'amber' | 'red' | 'blue' | 'default' {
  if (['approved', 'accepted', 'officially_verified', 'paid', 'processed'].includes(status)) return 'green'
  if (['rejected', 'dismissed', 'failed'].includes(status)) return 'red'
  if (['pending', 'created'].includes(status)) return 'amber'
  if (['reviewed', 'under_review'].includes(status)) return 'blue'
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

/** Approve / reject buttons with an optional reason field. */
function ApproveReject({
  onReview,
  busy,
}: {
  onReview: (status: 'approved' | 'rejected', reason: string | null) => void
  busy: boolean
}) {
  const [reason, setReason] = useState('')
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Input
        value={reason}
        onChange={(e) => setReason(e.target.value)}
        placeholder="Reason (optional)"
        aria-label="Review reason"
        className="w-44"
      />
      <Button size="sm" disabled={busy} onClick={() => onReview('approved', reason || null)}>Approve</Button>
      <Button size="sm" variant="danger" disabled={busy} onClick={() => onReview('rejected', reason || null)}>Reject</Button>
    </div>
  )
}

const refundSchema = z.object({
  payment_id: z.string().uuid('Enter a valid payment id.'),
  amount: z.coerce.number().int().positive('Amount must be a positive number of paise.'),
  reason: z.string().max(1000).optional(),
})

type RefundValues = z.infer<typeof refundSchema>

const refundReviewSchema = z.object({
  refund_id: z.string().uuid('Enter a valid refund id.'),
  status: z.enum(['approved', 'rejected', 'processed']),
  reason: z.string().max(1000).optional(),
})

type RefundReviewValues = z.infer<typeof refundReviewSchema>

export function SuperAdminPage() {
  const { user, getToken, signOut } = useAuth()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const [searchParams, setSearchParams] = useSearchParams()
  const initialTab = searchParams.get('tab')
  const [tab, setTabState] = useState<Tab>(
    TABS.some((t) => t.id === initialTab) ? (initialTab as Tab) : 'overview',
  )
  const setTab = (next: Tab) => {
    setTabState(next)
    setSearchParams(next === 'overview' ? {} : { tab: next }, { replace: true })
  }
  const [msg, setMsg] = useState<string | null>(null)
  const [signingOut, setSigningOut] = useState(false)

  // Latest callbacks for the idle timer, so the effect below only
  // re-runs when the signed-in user changes — a background Supabase
  // token refresh must not reset the inactivity clock.
  const signOutRef = useRef(signOut)
  signOutRef.current = signOut
  const navigateRef = useRef(navigate)
  navigateRef.current = navigate
  const queryClientRef = useRef(queryClient)
  queryClientRef.current = queryClient

  // Admin idle timeout: 30 minutes without mouse/keyboard/touch/scroll
  // activity on this page signs the user out and returns to /login.
  // Scoped to this page and a signed-in user only; normal users and
  // pages are unaffected. This is session hygiene — the server still
  // authorises every admin API call independently.
  const userId = user?.id
  useEffect(() => {
    if (!userId) return
    let lastActivity = Date.now()
    let lastRecorded = 0
    let timer: number | undefined
    let signingOutIdle = false

    const check = () => {
      const idleFor = Date.now() - lastActivity
      if (idleFor < ADMIN_IDLE_TIMEOUT_MS) {
        // Activity was recorded after this timer was scheduled (the
        // activity handler is throttled) — wait out the remainder
        // instead of signing out early.
        timer = window.setTimeout(check, ADMIN_IDLE_TIMEOUT_MS - idleFor)
        return
      }
      if (signingOutIdle) return
      signingOutIdle = true
      try {
        sessionStorage.setItem(ADMIN_IDLE_SIGNOUT_FLAG, new Date().toISOString())
      } catch {
        // sessionStorage may be unavailable (private mode) — the
        // sign-out below must still happen.
      }
      void (async () => {
        try {
          await signOutRef.current()
        } catch {
          // Even if sign-out fails, leave the admin page and drop any
          // cached admin data.
        } finally {
          queryClientRef.current.clear()
          navigateRef.current('/login', {
            replace: true,
            state: {
              from: '/admin',
              notice:
                'You were signed out after 30 minutes of inactivity on the super admin page. Please log in again.',
            },
          })
        }
      })()
    }

    const onActivity = () => {
      const now = Date.now()
      if (now - lastRecorded < 1000) return
      lastRecorded = now
      lastActivity = now
    }

    // capture:true so scrolling nested panels/tables also counts.
    const events = ['mousemove', 'mousedown', 'keydown', 'touchstart', 'scroll'] as const
    const options: AddEventListenerOptions = { passive: true, capture: true }
    for (const event of events) window.addEventListener(event, onActivity, options)
    timer = window.setTimeout(check, ADMIN_IDLE_TIMEOUT_MS)
    return () => {
      if (timer !== undefined) window.clearTimeout(timer)
      for (const event of events) window.removeEventListener(event, onActivity, options)
    }
  }, [userId])

  const signOutToLogin = async () => {
    setSigningOut(true)
    try {
      await signOut()
    } catch {
      // Still leave the admin page and clear cached admin data below.
    } finally {
      queryClient.clear()
      navigate('/login', { replace: true, state: { from: '/admin' } })
    }
  }

  // Users filters
  const [userSearch, setUserSearch] = useState('')
  const [userQ, setUserQ] = useState('')
  const [userRole, setUserRole] = useState('')
  const [userPage, setUserPage] = useState(1)

  // Colleges filters
  const [collegeStatus, setCollegeStatus] = useState('')
  const [collegePage, setCollegePage] = useState(1)

  // Verifications
  const [verStatus, setVerStatus] = useState('pending')
  const [verPage, setVerPage] = useState(1)
  const [instVerPage, setInstVerPage] = useState(1)

  // Reports
  const [reportStatus, setReportStatus] = useState('')
  const [reportPage, setReportPage] = useState(1)

  // Payments
  const [payStatus, setPayStatus] = useState('')
  const [payPage, setPayPage] = useState(1)

  // Audit
  const [auditAction, setAuditAction] = useState('')
  const [auditPage, setAuditPage] = useState(1)

  const tokenOrThrow = async () => {
    const token = await getToken()
    if (!token) throw new Error('Please log in again.')
    return token
  }

  const overview = useQuery({
    queryKey: ['super-admin-overview'],
    queryFn: async () => adminApi.superOverview(await tokenOrThrow()),
    retry: false,
  })

  const users = useQuery({
    queryKey: ['super-admin-users', userQ, userRole, userPage],
    queryFn: async () =>
      adminApi.listAdminUsers(await tokenOrThrow(), {
        q: userQ || undefined,
        role: userRole || undefined,
        page: userPage,
        limit: 10,
      }),
    enabled: tab === 'users',
  })

  const colleges = useQuery({
    queryKey: ['super-admin-colleges', collegeStatus, collegePage],
    queryFn: async () =>
      adminApi.listAdminColleges(await tokenOrThrow(), {
        verification_status: collegeStatus || undefined,
        page: collegePage,
        limit: 10,
      }),
    enabled: tab === 'colleges',
  })

  const studentVers = useQuery({
    queryKey: ['super-admin-verifications', verStatus, verPage],
    queryFn: async () =>
      adminApi.listStudentVerifications(await tokenOrThrow(), {
        status: verStatus || undefined,
        page: verPage,
        limit: 10,
      }),
    enabled: tab === 'verifications',
  })

  const instVers = useQuery({
    queryKey: ['super-admin-inst-verifications', verStatus, instVerPage],
    queryFn: async () =>
      adminApi.listInstitutionVerifications(await tokenOrThrow(), {
        status: verStatus || undefined,
        page: instVerPage,
        limit: 10,
      }),
    enabled: tab === 'verifications',
  })

  const reports = useQuery({
    queryKey: ['super-admin-reports', reportStatus, reportPage],
    queryFn: async () =>
      adminApi.listReports(await tokenOrThrow(), {
        status: reportStatus || undefined,
        page: reportPage,
        limit: 10,
      }),
    enabled: tab === 'reports',
  })

  const payments = useQuery({
    queryKey: ['super-admin-payments', payStatus, payPage],
    queryFn: async () =>
      adminApi.listPayments(await tokenOrThrow(), {
        status: payStatus || undefined,
        page: payPage,
        limit: 10,
      }),
    enabled: tab === 'payments',
  })

  const auditLogs = useQuery({
    queryKey: ['super-admin-audit', auditAction, auditPage],
    queryFn: async () =>
      adminApi.listAuditLogs(await tokenOrThrow(), {
        action: auditAction || undefined,
        page: auditPage,
        limit: 20,
      }),
    enabled: tab === 'audit',
  })

  const invalidate = async (keys: Array<readonly unknown[]>) => {
    for (const k of keys) await queryClient.invalidateQueries({ queryKey: k as never })
  }

  const collegeVerify = useMutation({
    mutationFn: async (v: { id: string; status: 'approved' | 'rejected'; reason: string | null }) =>
      adminApi.verifyCollege(await tokenOrThrow(), v.id, v.status, v.reason),
    onSuccess: async () => {
      setMsg('College verification updated.')
      await invalidate([['super-admin-colleges'], ['super-admin-overview']])
    },
    onError: (e) => setMsg(e instanceof Error ? e.message : 'Could not update the college.'),
  })

  const participatingToggle = useMutation({
    mutationFn: async (v: { id: string; participating: boolean }) =>
      adminApi.setCollegeParticipating(await tokenOrThrow(), v.id, v.participating),
    onSuccess: async (_row, v) => {
      setMsg(
        v.participating
          ? 'College is now participating — students can apply directly on College360.'
          : 'College is no longer participating — students are sent to the college’s own admission portal.',
      )
      await invalidate([['super-admin-colleges'], ['super-admin-overview']])
    },
    onError: (e) => setMsg(e instanceof Error ? e.message : 'Could not update the college.'),
  })

  const studentVerReview = useMutation({
    mutationFn: async (v: { id: string; status: 'approved' | 'rejected'; reason: string | null }) =>
      adminApi.reviewStudentVerification(await tokenOrThrow(), v.id, v.status, v.reason),
    onSuccess: async () => {
      setMsg('Student verification reviewed.')
      await invalidate([['super-admin-verifications'], ['super-admin-overview'], ['super-admin-users']])
    },
    onError: (e) => setMsg(e instanceof Error ? e.message : 'Could not review the verification.'),
  })

  const instVerReview = useMutation({
    mutationFn: async (v: { id: string; status: 'approved' | 'rejected'; reason: string | null }) =>
      adminApi.reviewInstitutionVerification(await tokenOrThrow(), v.id, v.status, v.reason),
    onSuccess: async () => {
      setMsg('Institution verification reviewed.')
      await invalidate([['super-admin-inst-verifications'], ['super-admin-overview'], ['super-admin-colleges']])
    },
    onError: (e) => setMsg(e instanceof Error ? e.message : 'Could not review the verification.'),
  })

  const reportReview = useMutation({
    mutationFn: async (v: { id: string; status: 'reviewed' | 'dismissed'; action: 'none' | 'delete_content'; kind?: 'general' | 'review' }) =>
      adminApi.reviewReport(await tokenOrThrow(), v.id, v),
    onSuccess: async () => {
      setMsg('Report reviewed.')
      await invalidate([['super-admin-reports'], ['super-admin-overview']])
    },
    onError: (e) => setMsg(e instanceof Error ? e.message : 'Could not review the report.'),
  })

  const deleteReview = useMutation({
    mutationFn: async (id: string) => adminApi.deleteAdminReview(await tokenOrThrow(), id),
    onSuccess: async () => {
      setMsg('Review deleted.')
      await invalidate([['super-admin-reports']])
    },
    onError: (e) => setMsg(e instanceof Error ? e.message : 'Could not delete the review.'),
  })

  const refundForm = useForm<RefundValues>({
    resolver: zodResolver(refundSchema),
    defaultValues: { payment_id: '', amount: undefined, reason: '' },
  })
  const refundReviewForm = useForm<RefundReviewValues>({
    resolver: zodResolver(refundReviewSchema),
    defaultValues: { refund_id: '', status: 'approved', reason: '' },
  })

  const createRefund = useMutation({
    mutationFn: async (v: RefundValues) =>
      adminApi.createRefund(await tokenOrThrow(), { payment_id: v.payment_id, amount: v.amount, reason: v.reason || null }),
    onSuccess: async (row) => {
      setMsg(`Refund created (id ${row.id}). Use the review form below to approve, reject or mark it processed.`)
      refundReviewForm.setValue('refund_id', row.id)
      refundForm.reset()
      await invalidate([['super-admin-payments']])
    },
    onError: (e) => setMsg(e instanceof Error ? e.message : 'Could not create the refund.'),
  })

  const reviewRefund = useMutation({
    mutationFn: async (v: RefundReviewValues) =>
      adminApi.reviewRefund(await tokenOrThrow(), v.refund_id, v.status, v.reason || null),
    onSuccess: async () => {
      setMsg('Refund reviewed.')
      refundReviewForm.reset()
    },
    onError: (e) => setMsg(e instanceof Error ? e.message : 'Could not review the refund.'),
  })

  const collegeFilterForm = useForm<{ verification_status: string }>({ defaultValues: { verification_status: '' } })
  const verFilterForm = useForm<{ status: string }>({ defaultValues: { status: 'pending' } })
  const reportFilterForm = useForm<{ status: string }>({ defaultValues: { status: '' } })
  const payFilterForm = useForm<{ status: string }>({ defaultValues: { status: '' } })

  if (!user) {
    return (
      <div className="container-x py-8">
        <EmptyState
          title="Log in to view the super admin dashboard"
          description="The super admin dashboard needs a signed-in account listed in SUPER_ADMIN_EMAILS."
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
    if (isMfaRequiredError(err)) {
      return (
        <div className="container-x py-8">
          <EmptyState
            title="MFA verification required"
            description="The server requires an MFA-verified session for super admin access, and this session was not verified with an authenticator, so admin access was refused. Sign out, then log in again and complete the authenticator (MFA) step. If you have not enrolled an authenticator for this account yet, enrol TOTP in Supabase Auth first, or ask whoever manages the backend settings (SUPER_ADMIN_EMAILS / SUPER_ADMIN_REQUIRE_MFA) for help. Do not switch MFA off just to get in."
            icon={<KeyRound className="h-6 w-6" aria-hidden />}
            action={
              <>
                <Button onClick={() => void signOutToLogin()} disabled={signingOut}>
                  {signingOut ? 'Signing out…' : 'Sign out and log in again'}
                </Button>
                <Link to="/dashboard"><Button variant="outline">Back to dashboard</Button></Link>
              </>
            }
          />
        </div>
      )
    }
    if (err instanceof ApiClientError && err.status === 403) {
      return (
        <div className="container-x py-8">
          <EmptyState
            title="You are not authorised to view this page"
            description="The super admin dashboard is only available to accounts listed as super admins. If you should have access, ask an existing super admin to add your email."
            icon={<ShieldAlert className="h-6 w-6" aria-hidden />}
            action={<Link to="/dashboard"><Button variant="outline">Back to dashboard</Button></Link>}
          />
        </div>
      )
    }
    return (
      <div className="container-x py-8">
        <ErrorState error={err} onRetry={() => overview.refetch()} title="Could not load the super admin dashboard" />
      </div>
    )
  }

  const ov = overview.data

  return (
    <div className="container-x py-8">
      <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-start sm:justify-between">
        <div className="min-w-0">
          <h1 className="break-words text-2xl font-bold tracking-tight text-slate-900">Super admin</h1>
          <p className="mt-1 text-slate-600">
            College approval review queue, ownership claims, moderation, verifications, payments
            and audit log. No college is public until it is Approved in the review queue.
          </p>
          <p className="mt-2 flex items-center gap-1.5 text-xs text-slate-500">
            <ShieldCheck className="h-3.5 w-3.5 shrink-0" aria-hidden />
            For security, you will be signed out after 30 minutes of inactivity.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Link to="/admin/colleges/new" className="btn-primary flex-1 sm:flex-none">Add college</Link>
          <Link to="/admin/import" className="btn-secondary flex-1 sm:flex-none">Bulk import</Link>
        </div>
      </div>
      {msg && <p className="mt-3 text-sm text-muted" role="status">{msg}</p>}

      <div className="-mx-1 mt-6 flex gap-2 overflow-x-auto px-1 pb-1 sm:mx-0 sm:flex-wrap sm:overflow-visible sm:px-0 sm:pb-0" role="tablist" aria-label="Super admin sections">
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
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              <Stat label="Users (students + alumni)" value={ov.users} />
              <Stat label="Colleges" value={ov.colleges} />
              <Stat label="Applications" value={ov.applications ?? '—'} />
              <Stat label="Sessions" value={ov.sessions ?? '—'} />
              <Stat label="Pending verifications" value={ov.pending_verifications} />
              <Stat label="Open reports" value={ov.open_reports} />
            </div>
            <Card>
              <CardHeader title="Payments by status" subtitle={ov.payments_available ? 'Totals are in paise, from real payment rows.' : 'Payment data is unavailable until the payments table is set up.'} />
              <CardContent>
                {Object.keys(ov.payments_by_status).length === 0 ? (
                  <EmptyState title="No payments yet" description="Payments will be summarised here once they exist." />
                ) : (
                  <div className="space-y-2">
                    {Object.entries(ov.payments_by_status).map(([s, v]) => (
                      <div key={s} className="flex items-center justify-between gap-3 text-sm">
                        <span className="min-w-0 break-words text-ink">{s} <span className="text-muted">({v.count})</span></span>
                        <span className="shrink-0 text-right font-semibold text-ink">₹{(v.total_amount / 100).toLocaleString('en-IN')}</span>
                      </div>
                    ))}
                  </div>
                )}
              </CardContent>
            </Card>
          </div>
        )}

        {tab === 'review' && <ReviewQueueTab tokenOrThrow={tokenOrThrow} />}

        {tab === 'claims' && <ClaimsTab tokenOrThrow={tokenOrThrow} />}

        {tab === 'users' && (
          <Card>
            <CardHeader title="Users" subtitle="Student and alumni profiles. No emails or phone numbers are shown here." />
            <CardContent>
              <form
                className="mb-4 flex flex-wrap gap-2"
                onSubmit={(e) => {
                  e.preventDefault()
                  setUserQ(userSearch.trim())
                  setUserPage(1)
                }}
              >
                <Input value={userSearch} onChange={(e) => setUserSearch(e.target.value)} placeholder="Search by name or user id…" aria-label="Search users" className="w-full min-w-0 sm:w-64" />
                <Select
                  value={userRole}
                  onChange={(e) => {
                    setUserRole(e.target.value)
                    setUserPage(1)
                  }}
                  aria-label="Filter by role"
                  className="w-full min-w-0 sm:w-auto"
                >
                  <option value="">All roles</option>
                  <option value="student">Student</option>
                  <option value="alumni">Alumni</option>
                </Select>
                <Button type="submit" size="sm" className="w-full sm:w-auto">Search</Button>
              </form>
              {users.isPending ? (
                <LoadingSkeleton lines={4} />
              ) : users.isError ? (
                <ErrorState error={users.error} onRetry={() => users.refetch()} title="Could not load users" />
              ) : users.data.data.length === 0 ? (
                <EmptyState title="No users found" description="Try a different search or role filter." />
              ) : (
                <>
                  <TableWrap>
                    <table className="w-full min-w-[620px] text-left text-sm">
                      <thead>
                        <tr className="border-b border-slate-100 text-muted">
                          <th className="px-4 py-3 font-medium">Name</th>
                          <th className="px-4 py-3 font-medium">Role</th>
                          <th className="px-4 py-3 font-medium">College</th>
                          <th className="px-4 py-3 font-medium">Verified</th>
                          <th className="px-4 py-3 font-medium">User id</th>
                        </tr>
                      </thead>
                      <tbody>
                        {users.data.data.map((u) => (
                          <tr key={`${u.role}-${u.user_id}`} className="border-b border-slate-50">
                            <td className="px-4 py-3 font-semibold text-ink">{u.name ?? '—'}</td>
                            <td className="px-4 py-3"><Badge tone="navy">{u.role}</Badge></td>
                            <td className="px-4 py-3 text-muted">{u.college_name ?? '—'}</td>
                            <td className="px-4 py-3"><Badge tone={u.verified ? 'green' : 'default'}>{u.verified ? 'Verified' : 'Not verified'}</Badge></td>
                            <td className="px-4 py-3 font-mono text-xs">{u.user_id.slice(0, 8)}…</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </TableWrap>
                  <Pagination page={users.data.page} totalPages={users.data.totalPages} onPage={setUserPage} />
                </>
              )}
            </CardContent>
          </Card>
        )}

        {tab === 'colleges' && (
          <Card>
            <CardHeader title="Colleges" />
            <CardContent>
              <div className="mb-4 flex flex-col items-stretch gap-2 sm:flex-row sm:flex-wrap sm:items-center [&>select]:w-full sm:[&>select]:w-auto">
                <label htmlFor="sa-college-status" className="text-sm font-medium text-ink">Verification status</label>
                <Controller
                  name="verification_status"
                  control={collegeFilterForm.control}
                  render={({ field }) => (
                    <Select
                      id="sa-college-status"
                      value={field.value}
                      onChange={(e) => {
                        field.onChange(e.target.value)
                        setCollegeStatus(e.target.value)
                        setCollegePage(1)
                      }}
                      onBlur={field.onBlur}
                    >
                      <option value="">All</option>
                      {['officially_verified', 'pending_verification', 'rejected', 'demo', 'college_reported', 'student_reported', 'independently_corroborated', 'outdated'].map((s) => (
                        <option key={s} value={s}>{humanizeStatus(s)}</option>
                      ))}
                    </Select>
                  )}
                />
              </div>
              {colleges.isPending ? (
                <LoadingSkeleton lines={4} />
              ) : colleges.isError ? (
                <ErrorState error={colleges.error} onRetry={() => colleges.refetch()} title="Could not load colleges" />
              ) : colleges.data.data.length === 0 ? (
                <EmptyState title="No colleges found" description="Try a different verification filter." />
              ) : (
                <>
                  <TableWrap>
                    <table className="w-full min-w-[720px] text-left text-sm">
                      <thead>
                        <tr className="border-b border-slate-100 text-muted">
                          <th className="px-4 py-3 font-medium">College</th>
                          <th className="px-4 py-3 font-medium">City</th>
                          <th className="px-4 py-3 font-medium">Verification</th>
                          <th className="px-4 py-3 font-medium">Direct apply</th>
                          <th className="px-4 py-3 font-medium">Verify</th>
                        </tr>
                      </thead>
                      <tbody>
                        {colleges.data.data.map((c) => {
                          const participating =
                            c.participating === true
                          const toggling =
                            participatingToggle.isPending && participatingToggle.variables?.id === c.id
                          return (
                            <tr key={c.id} className="border-b border-slate-50 align-top">
                              <td className="px-4 py-3 font-semibold text-ink">
                                {c.name}
                                <Link
                                  to={`/admin/colleges/${c.id}/edit`}
                                  className="mt-0.5 block text-xs font-medium text-royal hover:underline"
                                >
                                  Edit profile
                                </Link>
                              </td>
                              <td className="px-4 py-3 text-muted">{c.city}, {c.state}</td>
                              <td className="px-4 py-3"><Badge tone={tone(c.verification_status)}>{humanizeStatus(c.verification_status)}</Badge></td>
                              <td className="px-4 py-3">
                                <button
                                  type="button"
                                  role="switch"
                                  aria-checked={participating}
                                  aria-label={`Direct apply for ${c.name}`}
                                  disabled={toggling}
                                  onClick={() =>
                                    participatingToggle.mutate({ id: c.id, participating: !participating })
                                  }
                                  className={`inline-flex items-center gap-2 rounded-full px-3 py-1.5 text-xs font-semibold transition disabled:cursor-not-allowed disabled:opacity-50 ${
                                    participating ? 'bg-green-100 text-green-800' : 'bg-slate-100 text-slate-600'
                                  }`}
                                >
                                  <span
                                    className={`h-2 w-2 rounded-full ${participating ? 'bg-green-600' : 'bg-slate-400'}`}
                                    aria-hidden
                                  />
                                  {toggling ? 'Saving…' : participating ? 'Participating' : 'Not participating'}
                                </button>
                              </td>
                              <td className="px-4 py-3">
                                <ApproveReject
                                  busy={collegeVerify.isPending}
                                  onReview={(status, reason) => collegeVerify.mutate({ id: c.id, status, reason })}
                                />
                              </td>
                            </tr>
                          )
                        })}
                      </tbody>
                    </table>
                  </TableWrap>
                  <Pagination page={colleges.data.page} totalPages={colleges.data.totalPages} onPage={setCollegePage} />
                </>
              )}
            </CardContent>
          </Card>
        )}

        {tab === 'verifications' && (
          <div className="space-y-5">
            <Card>
              <CardHeader title="Verification queues" />
              <CardContent>
                <div className="mb-4 flex flex-col items-stretch gap-2 sm:flex-row sm:flex-wrap sm:items-center [&>select]:w-full sm:[&>select]:w-auto">
                  <label htmlFor="sa-ver-status" className="text-sm font-medium text-ink">Status</label>
                  <Controller
                    name="status"
                    control={verFilterForm.control}
                    render={({ field }) => (
                      <Select
                        id="sa-ver-status"
                        value={field.value}
                        onChange={(e) => {
                          field.onChange(e.target.value)
                          setVerStatus(e.target.value)
                          setVerPage(1)
                          setInstVerPage(1)
                        }}
                        onBlur={field.onBlur}
                      >
                        <option value="">All</option>
                        <option value="pending">Pending</option>
                        <option value="approved">Approved</option>
                        <option value="rejected">Rejected</option>
                      </Select>
                    )}
                  />
                </div>
                <h3 className="mb-2 text-base font-semibold text-ink">Student verifications</h3>
                {studentVers.isPending ? (
                  <LoadingSkeleton lines={3} />
                ) : studentVers.isError ? (
                  <ErrorState error={studentVers.error} onRetry={() => studentVers.refetch()} title="Could not load student verifications" />
                ) : studentVers.data.data.length === 0 ? (
                  <EmptyState title="No student verifications" description="Nothing in this queue for the selected status." />
                ) : (
                  <>
                    <TableWrap>
                      <table className="w-full min-w-[640px] text-left text-sm">
                        <thead>
                          <tr className="border-b border-slate-100 text-muted">
                            <th className="px-4 py-3 font-medium">User</th>
                            <th className="px-4 py-3 font-medium">Document</th>
                            <th className="px-4 py-3 font-medium">Status</th>
                            <th className="px-4 py-3 font-medium">Review</th>
                          </tr>
                        </thead>
                        <tbody>
                          {studentVers.data.data.map((v) => (
                            <tr key={v.id} className="border-b border-slate-50 align-top">
                              <td className="px-4 py-3 font-mono text-xs">{v.user_id.slice(0, 8)}…</td>
                              <td className="px-4 py-3">
                                {v.document_url ? <a className="text-royal hover:underline" href={v.document_url} target="_blank" rel="noreferrer">View document</a> : '—'}
                              </td>
                              <td className="px-4 py-3"><Badge tone={tone(v.status)}>{v.status}</Badge></td>
                              <td className="px-4 py-3">
                                <ApproveReject busy={studentVerReview.isPending} onReview={(status, reason) => studentVerReview.mutate({ id: v.id, status, reason })} />
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </TableWrap>
                    <Pagination page={studentVers.data.page} totalPages={studentVers.data.totalPages} onPage={setVerPage} />
                  </>
                )}
                <h3 className="mb-2 mt-6 text-base font-semibold text-ink">Institution verifications</h3>
                {instVers.isPending ? (
                  <LoadingSkeleton lines={3} />
                ) : instVers.isError ? (
                  <ErrorState error={instVers.error} onRetry={() => instVers.refetch()} title="Could not load institution verifications" />
                ) : instVers.data.data.length === 0 ? (
                  <EmptyState title="No institution verifications" description="Nothing in this queue for the selected status." />
                ) : (
                  <>
                    <TableWrap>
                      <table className="w-full min-w-[640px] text-left text-sm">
                        <thead>
                          <tr className="border-b border-slate-100 text-muted">
                            <th className="px-4 py-3 font-medium">College id</th>
                            <th className="px-4 py-3 font-medium">Requested by</th>
                            <th className="px-4 py-3 font-medium">Status</th>
                            <th className="px-4 py-3 font-medium">Review</th>
                          </tr>
                        </thead>
                        <tbody>
                          {instVers.data.data.map((v) => (
                            <tr key={v.id} className="border-b border-slate-50 align-top">
                              <td className="px-4 py-3 font-mono text-xs">{v.college_id.slice(0, 8)}…</td>
                              <td className="px-4 py-3 font-mono text-xs">{v.requested_by.slice(0, 8)}…</td>
                              <td className="px-4 py-3"><Badge tone={tone(v.status)}>{v.status}</Badge></td>
                              <td className="px-4 py-3">
                                <ApproveReject busy={instVerReview.isPending} onReview={(status, reason) => instVerReview.mutate({ id: v.id, status, reason })} />
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </TableWrap>
                    <Pagination page={instVers.data.page} totalPages={instVers.data.totalPages} onPage={setInstVerPage} />
                  </>
                )}
              </CardContent>
            </Card>
          </div>
        )}

        {tab === 'reports' && (
          <Card>
            <CardHeader title="Moderation reports" subtitle="General reports (posts, users, comments) and review reports, merged." />
            <CardContent>
              <div className="mb-4 flex flex-col items-stretch gap-2 sm:flex-row sm:flex-wrap sm:items-center [&>select]:w-full sm:[&>select]:w-auto">
                <label htmlFor="sa-report-status" className="text-sm font-medium text-ink">Status</label>
                <Controller
                  name="status"
                  control={reportFilterForm.control}
                  render={({ field }) => (
                    <Select
                      id="sa-report-status"
                      value={field.value}
                      onChange={(e) => {
                        field.onChange(e.target.value)
                        setReportStatus(e.target.value)
                        setReportPage(1)
                      }}
                      onBlur={field.onBlur}
                    >
                      <option value="">All</option>
                      <option value="pending">Pending</option>
                      <option value="reviewed">Reviewed</option>
                      <option value="dismissed">Dismissed</option>
                    </Select>
                  )}
                />
              </div>
              {reports.isPending ? (
                <LoadingSkeleton lines={4} />
              ) : reports.isError ? (
                <ErrorState error={reports.error} onRetry={() => reports.refetch()} title="Could not load reports" />
              ) : reports.data.data.length === 0 ? (
                <EmptyState title="No reports" description="Nothing in the moderation queue for the selected status." icon={<ListChecks className="h-6 w-6" aria-hidden />} />
              ) : (
                <>
                  <div className="space-y-4">
                    {reports.data.data.map((r) => (
                      <ReportRow
                        key={`${r.kind}-${r.id}`}
                        report={r}
                        busy={reportReview.isPending}
                        onReview={(status, action) => reportReview.mutate({ id: r.id, status, action, kind: r.kind })}
                        onDeleteReview={(reviewId) => deleteReview.mutate(reviewId)}
                      />
                    ))}
                  </div>
                  <Pagination page={reports.data.page} totalPages={reports.data.totalPages} onPage={setReportPage} />
                </>
              )}
            </CardContent>
          </Card>
        )}

        {tab === 'payments' && (
          <div className="space-y-5">
            <Card>
              <CardHeader title="Payments" subtitle="Amounts are in paise." />
              <CardContent>
                <div className="mb-4 flex flex-col items-stretch gap-2 sm:flex-row sm:flex-wrap sm:items-center [&>select]:w-full sm:[&>select]:w-auto">
                  <label htmlFor="sa-pay-status" className="text-sm font-medium text-ink">Status</label>
                  <Controller
                    name="status"
                    control={payFilterForm.control}
                    render={({ field }) => (
                      <Select
                        id="sa-pay-status"
                        value={field.value}
                        onChange={(e) => {
                          field.onChange(e.target.value)
                          setPayStatus(e.target.value)
                          setPayPage(1)
                        }}
                        onBlur={field.onBlur}
                      >
                        <option value="">All</option>
                        <option value="created">Created</option>
                        <option value="paid">Paid</option>
                        <option value="failed">Failed</option>
                      </Select>
                    )}
                  />
                </div>
                {payments.isPending ? (
                  <LoadingSkeleton lines={4} />
                ) : payments.isError ? (
                  <ErrorState error={payments.error} onRetry={() => payments.refetch()} title="Could not load payments" />
                ) : payments.data.data.length === 0 ? (
                  <EmptyState title="No payments found" description="Try a different status filter." />
                ) : (
                  <>
                    <TableWrap>
                      <table className="w-full min-w-[620px] text-left text-sm">
                        <thead>
                          <tr className="border-b border-slate-100 text-muted">
                            <th className="px-4 py-3 font-medium">Payment</th>
                            <th className="px-4 py-3 font-medium">Purpose</th>
                            <th className="px-4 py-3 font-medium">Amount</th>
                            <th className="px-4 py-3 font-medium">Status</th>
                            <th className="px-4 py-3 font-medium">Refund</th>
                          </tr>
                        </thead>
                        <tbody>
                          {payments.data.data.map((p) => (
                            <tr key={p.id} className="border-b border-slate-50">
                              <td className="px-4 py-3 font-mono text-xs">{p.id.slice(0, 8)}…</td>
                              <td className="px-4 py-3">{p.purpose}</td>
                              <td className="px-4 py-3">₹{(p.amount / 100).toLocaleString('en-IN')}</td>
                              <td className="px-4 py-3"><Badge tone={tone(p.status)}>{p.status}</Badge></td>
                              <td className="px-4 py-3">
                                <Button
                                  variant="outline"
                                  size="sm"
                                  onClick={() => refundForm.setValue('payment_id', p.id)}
                                >
                                  Create refund
                                </Button>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </TableWrap>
                    <Pagination page={payments.data.page} totalPages={payments.data.totalPages} onPage={setPayPage} />
                  </>
                )}
              </CardContent>
            </Card>
            <Card>
              <CardHeader title="Create a refund" subtitle="Refunds are created by super admins only — users cannot create them." />
              <CardContent>
                <form onSubmit={refundForm.handleSubmit((v) => createRefund.mutate(v))} className="grid gap-4 sm:grid-cols-3" noValidate>
                  <div>
                    <label htmlFor="sa-refund-payment" className="label">Payment id</label>
                    <Input id="sa-refund-payment" {...refundForm.register('payment_id')} />
                    {refundForm.formState.errors.payment_id && <p className="mt-1 text-sm text-danger">{refundForm.formState.errors.payment_id.message}</p>}
                  </div>
                  <div>
                    <label htmlFor="sa-refund-amount" className="label">Amount (paise)</label>
                    <Input id="sa-refund-amount" type="number" min={1} {...refundForm.register('amount')} />
                    {refundForm.formState.errors.amount && <p className="mt-1 text-sm text-danger">{refundForm.formState.errors.amount.message}</p>}
                  </div>
                  <div>
                    <label htmlFor="sa-refund-reason" className="label">Reason</label>
                    <Input id="sa-refund-reason" {...refundForm.register('reason')} />
                  </div>
                  <div className="sm:col-span-3">
                    <Button type="submit" className="w-full sm:w-auto" disabled={createRefund.isPending}>{createRefund.isPending ? 'Creating…' : 'Create refund'}</Button>
                  </div>
                </form>
              </CardContent>
            </Card>
            <Card>
              <CardHeader title="Review a refund" subtitle="Approve, reject, or mark a refund as processed." />
              <CardContent>
                <form onSubmit={refundReviewForm.handleSubmit((v) => reviewRefund.mutate(v))} className="grid gap-4 sm:grid-cols-3" noValidate>
                  <div>
                    <label htmlFor="sa-refund-id" className="label">Refund id</label>
                    <Input id="sa-refund-id" {...refundReviewForm.register('refund_id')} />
                    {refundReviewForm.formState.errors.refund_id && <p className="mt-1 text-sm text-danger">{refundReviewForm.formState.errors.refund_id.message}</p>}
                  </div>
                  <div>
                    <label htmlFor="sa-refund-status" className="label">Status</label>
                    <Controller
                      name="status"
                      control={refundReviewForm.control}
                      render={({ field }) => (
                        <Select id="sa-refund-status" value={field.value} onChange={(e) => field.onChange(e.target.value)} onBlur={field.onBlur}>
                          <option value="approved">Approved</option>
                          <option value="rejected">Rejected</option>
                          <option value="processed">Processed</option>
                        </Select>
                      )}
                    />
                  </div>
                  <div>
                    <label htmlFor="sa-refund-review-reason" className="label">Reason</label>
                    <Input id="sa-refund-review-reason" {...refundReviewForm.register('reason')} />
                  </div>
                  <div className="sm:col-span-3">
                    <Button type="submit" className="w-full sm:w-auto" disabled={reviewRefund.isPending}>{reviewRefund.isPending ? 'Saving…' : 'Review refund'}</Button>
                  </div>
                </form>
              </CardContent>
            </Card>
          </div>
        )}

        {tab === 'student-connect' && <StudentConnectAdminTab tokenOrThrow={tokenOrThrow} />}

        {tab === 'audit' && (
          <Card>
            <CardHeader title="Audit log" subtitle="Append-only record of admin actions." />
            <CardContent>
              <form
                className="mb-4 flex flex-wrap gap-2"
                onSubmit={(e) => {
                  e.preventDefault()
                  setAuditPage(1)
                }}
              >
                <Input
                  value={auditAction}
                  onChange={(e) => setAuditAction(e.target.value)}
                  placeholder="Filter by action, e.g. college.profile.updated"
                  aria-label="Filter audit log by action"
                  className="w-full min-w-0 sm:w-72"
                />
                <Button type="submit" size="sm" className="w-full sm:w-auto">Filter</Button>
              </form>
              {auditLogs.isPending ? (
                <LoadingSkeleton lines={4} />
              ) : auditLogs.isError ? (
                <ErrorState error={auditLogs.error} onRetry={() => auditLogs.refetch()} title="Could not load the audit log" />
              ) : auditLogs.data.data.length === 0 ? (
                <EmptyState title="No audit entries" description="Admin actions will be recorded here." />
              ) : (
                <>
                  <TableWrap>
                    <table className="w-full min-w-[640px] text-left text-sm">
                      <thead>
                        <tr className="border-b border-slate-100 text-muted">
                          <th className="px-4 py-3 font-medium">When</th>
                          <th className="px-4 py-3 font-medium">Action</th>
                          <th className="px-4 py-3 font-medium">Entity</th>
                          <th className="px-4 py-3 font-medium">By (user id)</th>
                        </tr>
                      </thead>
                      <tbody>
                        {auditLogs.data.data.map((a) => (
                          <tr key={a.id} className="border-b border-slate-50">
                            <td className="px-4 py-3 text-muted">{a.created_at ? new Date(a.created_at).toLocaleString('en-IN') : '—'}</td>
                            <td className="px-4 py-3 font-semibold text-ink">{a.action}</td>
                            <td className="px-4 py-3 text-muted">{a.entity_type ?? '—'}{a.entity_id ? ` · ${a.entity_id.slice(0, 8)}…` : ''}</td>
                            <td className="px-4 py-3 font-mono text-xs">{a.user_id ? `${a.user_id.slice(0, 8)}…` : '—'}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </TableWrap>
                  <Pagination page={auditLogs.data.page} totalPages={auditLogs.data.totalPages} onPage={setAuditPage} />
                </>
              )}
            </CardContent>
          </Card>
        )}
      </div>
    </div>
  )
}

function ReportRow({
  report,
  busy,
  onReview,
  onDeleteReview,
}: {
  report: AdminReportRow
  busy: boolean
  onReview: (status: 'reviewed' | 'dismissed', action: 'none' | 'delete_content') => void
  onDeleteReview: (reviewId: string) => void
}) {
  const [deleteContent, setDeleteContent] = useState(false)
  return (
    <div className="rounded-xl border border-slate-200 p-4">
      <div className="flex flex-wrap items-center gap-2">
        <Badge tone={report.kind === 'review' ? 'violet' : 'navy'}>{report.kind === 'review' ? 'Review report' : 'General report'}</Badge>
        <Badge tone={tone(report.status)}>{report.status}</Badge>
        <span className="text-sm text-muted">
          {report.kind === 'review'
            ? `Review ${report.review_id?.slice(0, 8)}…`
            : `${report.target_type ?? 'target'} ${report.target_id?.slice(0, 8)}…`}
        </span>
      </div>
      <p className="mt-2 break-words text-sm text-ink">{report.reason}</p>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <label className="flex min-h-10 basis-full items-center gap-2 text-sm text-ink sm:basis-auto">
          <input
            type="checkbox"
            checked={deleteContent}
            onChange={(e) => setDeleteContent(e.target.checked)}
            disabled={report.kind === 'general' && report.target_type === 'user'}
          />
          Delete reported content
        </label>
        <Button size="sm" disabled={busy} onClick={() => onReview('reviewed', deleteContent ? 'delete_content' : 'none')}>
          Mark reviewed
        </Button>
        <Button size="sm" variant="outline" disabled={busy} onClick={() => onReview('dismissed', 'none')}>
          Dismiss
        </Button>
        {report.kind === 'review' && report.review_id && (
          <Button size="sm" variant="danger" disabled={busy} onClick={() => onDeleteReview(report.review_id!)}>
            Delete review
          </Button>
        )}
      </div>
      {report.kind === 'general' && report.target_type === 'user' && (
        <p className="mt-2 text-xs text-muted">Content deletion is not available for reports against a user account.</p>
      )}
    </div>
  )
}
