// /admin/review/:collegeId — super-admin review workspace for one college:
// full details, intake info, supporting documents, duplicate candidates,
// approval history, and the approve / reject / request-info / suspend /
// reinstate actions. Only Approved (published) colleges are public.
import { useState, type ReactNode } from 'react'
import { Link, useParams } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  ArrowLeft,
  Ban,
  CheckCircle2,
  Copy,
  ExternalLink,
  Flag,
  History,
  Info,
  Pencil,
  RotateCcw,
  ShieldAlert,
  XCircle,
} from 'lucide-react'
import { ApiClientError } from '../lib/api'
import {
  approvalApi,
  channelLabel,
  collegeStatusLabel,
  flagLabel,
  historyActionLabel,
  type ReviewCollege,
} from '../lib/apiApproval'
import { formatDate } from '../lib/calculators'
import { safeExternalUrl } from '../lib/apiCollegeProfile'
import { useAuth } from '../context/AuthContext'
import { ActionDialog, CollegeStatusPill, DocumentList } from '../components/ApprovalWidgets'
import { EmptyState } from '../components/EmptyState'
import { ErrorState } from '../components/ErrorState'
import { LoadingSkeleton } from '../components/LoadingSkeleton'
import { Badge } from '../components/ui/badge'
import { Button } from '../components/ui/button'
import { Card, CardContent, CardHeader } from '../components/ui/card'

type ReviewAction = 'approve' | 'reject' | 'request-info' | 'suspend' | 'reinstate'

function DetailRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid gap-0.5 py-2 sm:grid-cols-[180px_1fr] sm:gap-3">
      <dt className="text-sm font-medium text-muted">{label}</dt>
      <dd className="min-w-0 break-words text-sm text-ink">{children}</dd>
    </div>
  )
}

function text(v: unknown): string | null {
  if (v == null) return null
  const s = String(v).trim()
  return s ? s : null
}

export function AdminReviewDetailPage() {
  const { collegeId } = useParams()
  const { getToken } = useAuth()
  const queryClient = useQueryClient()
  const [pending, setPending] = useState<ReviewAction | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [msg, setMsg] = useState<string | null>(null)

  const tokenOrThrow = async () => {
    const token = await getToken()
    if (!token) throw new ApiClientError('Log in as a super admin to review colleges.', 401)
    return token
  }

  const detail = useQuery({
    queryKey: ['admin-review-detail', collegeId],
    queryFn: async () => approvalApi.reviewDetail(await tokenOrThrow(), collegeId!),
    enabled: !!collegeId,
    retry: false,
  })

  const act = useMutation({
    mutationFn: async (v: { action: ReviewAction; text: string }) => {
      const token = await tokenOrThrow()
      const id = collegeId!
      switch (v.action) {
        case 'approve':
          return approvalApi.approveCollege(token, id)
        case 'reject':
          return approvalApi.rejectCollege(token, id, v.text)
        case 'request-info':
          return approvalApi.requestCollegeInfo(token, id, v.text)
        case 'suspend':
          return approvalApi.suspendCollege(token, id, v.text)
        case 'reinstate':
          return approvalApi.reinstateCollege(token, id)
      }
    },
    onSuccess: async (_res, v) => {
      setPending(null)
      setActionError(null)
      setMsg(
        v.action === 'approve'
          ? 'College approved — it is now public in Explore, search and listings, and the approval is recorded in the history below.'
          : v.action === 'reject'
            ? 'College rejected. It stays out of public listings; the owner can see your reason.'
            : v.action === 'request-info'
              ? 'Information requested. The owner can respond from My submissions, which returns it to Pending review.'
              : v.action === 'suspend'
                ? 'College suspended — removed from public listings until reinstated.'
                : 'College reinstated. Check its status above to confirm whether it is public again or back in review.',
      )
      await queryClient.invalidateQueries({ queryKey: ['admin-review-detail', collegeId] })
      await queryClient.invalidateQueries({ queryKey: ['admin-review-queue'] })
      await queryClient.invalidateQueries({ queryKey: ['super-admin-overview'] })
      await queryClient.invalidateQueries({ queryKey: ['super-admin-colleges'] })
    },
    onError: (e) =>
      setActionError(e instanceof Error ? e.message : 'The action failed. Please try again.'),
  })

  if (detail.isPending) {
    return (
      <div className="container-x py-8">
        <LoadingSkeleton lines={6} />
      </div>
    )
  }

  if (detail.isError || !detail.data) {
    const err = detail.error
    if (err instanceof ApiClientError && err.status === 403) {
      return (
        <div className="container-x py-8">
          <EmptyState
            title="You are not authorised to review colleges"
            description="The review workspace is only available to super admins."
            icon={<ShieldAlert className="h-6 w-6" aria-hidden />}
            action={<Link to="/dashboard" className="btn-secondary">Back to dashboard</Link>}
          />
        </div>
      )
    }
    return (
      <div className="container-x py-8">
        <ErrorState
          error={err}
          onRetry={() => detail.refetch()}
          title="Could not load this college for review"
        />
        <p className="mt-4 text-sm">
          <Link to="/admin?tab=review" className="font-medium text-royal hover:underline">
            ← Back to the review queue
          </Link>
        </p>
      </div>
    )
  }

  const college: ReviewCollege = detail.data.college
  const duplicates = detail.data.duplicates ?? []
  const history = detail.data.history ?? []
  const status = college.status ?? 'draft'
  const flags = college.flags ?? []
  const submissionMessage = text(college.submission_message) ?? text(college.message)
  const stream = Array.isArray(college.stream)
    ? college.stream.join(', ')
    : text(college.stream)

  const canApprove = ['pending_review', 'info_requested', 'draft'].includes(status)
  const canReject = ['pending_review', 'info_requested', 'draft'].includes(status)
  const canRequestInfo = ['pending_review', 'info_requested', 'draft'].includes(status)
  const canSuspend = status === 'published'
  const canReinstate = status === 'suspended' || status === 'rejected'

  const openAction = (action: ReviewAction) => {
    setActionError(null)
    setPending(action)
  }

  const dialogConfig: Record<
    ReviewAction,
    { title: string; description: ReactNode; confirmLabel: string; danger?: boolean; requireText?: boolean; textLabel?: string; textPlaceholder?: string }
  > = {
    approve: {
      title: `Approve “${college.name}”?`,
      description: (
        <p>
          Verify the college details, supporting documents and government records first, and check
          the duplicate candidates. Approving records your approval and makes the listing public
          in Explore, search and listings immediately.
          {flags.length > 0 && (
            <>
              {' '}
              <strong>
                This college is flagged ({flags.map(flagLabel).join(', ')}) — approving anyway is
                your explicit decision.
              </strong>
            </>
          )}
        </p>
      ),
      confirmLabel: 'Approve and publish',
    },
    reject: {
      title: `Reject “${college.name}”?`,
      description: (
        <p>The college stays out of public listings. The owner will see your reason.</p>
      ),
      confirmLabel: 'Reject college',
      danger: true,
      requireText: true,
      textLabel: 'Reason for rejection',
      textPlaceholder: 'e.g. Could not verify this institution in AISHE/UGC records.',
    },
    'request-info': {
      title: `Request information — “${college.name}”`,
      description: (
        <p>
          The owner will see your message under My submissions and can respond with details or
          documents, which returns the college to Pending review.
        </p>
      ),
      confirmLabel: 'Send request',
      requireText: true,
      textLabel: 'What information do you need?',
      textPlaceholder: 'e.g. Please upload the AICTE approval letter for the current academic year.',
    },
    suspend: {
      title: `Suspend “${college.name}”?`,
      description: (
        <p>
          The college is currently Approved and public. Suspending removes it from Explore,
          search and listings until it is reinstated.
        </p>
      ),
      confirmLabel: 'Suspend college',
      danger: true,
      requireText: true,
      textLabel: 'Reason for suspension',
      textPlaceholder: 'e.g. Listing details reported incorrect; suspended pending re-verification.',
    },
    reinstate: {
      title: `Reinstate “${college.name}”?`,
      description: (
        <p>
          This reverses the {status === 'suspended' ? 'suspension' : 'rejection'}. Confirm the
          resulting status after reinstating — the college is public only once it is Approved.
        </p>
      ),
      confirmLabel: 'Reinstate college',
    },
  }

  return (
    <div className="container-x py-8">
      <p className="text-sm">
        <Link to="/admin?tab=review" className="inline-flex items-center gap-1 font-medium text-royal hover:underline">
          <ArrowLeft className="h-4 w-4" aria-hidden /> Back to the review queue
        </Link>
      </p>

      <div className="mt-3 flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-start sm:justify-between">
        <div className="min-w-0">
          <h1 className="break-words text-2xl font-bold tracking-tight text-slate-900">{college.name}</h1>
          <p className="mt-1 text-slate-600">
            {[college.city, college.district, college.state].filter(Boolean).join(', ') || 'Location not provided'}
          </p>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <CollegeStatusPill status={status} />
            <Badge tone="navy">{channelLabel(college.intake_channel)}</Badge>
            {flags.map((f) => (
              <Badge key={f} tone="amber">
                <Flag className="h-3 w-3" aria-hidden /> {flagLabel(f)}
              </Badge>
            ))}
            {status !== 'published' && (
              <span className="text-xs text-muted">Not public — only Approved colleges are listed.</span>
            )}
          </div>
        </div>
        <div className="flex w-full flex-wrap gap-2 sm:w-auto [&>*]:flex-1 sm:[&>*]:flex-none">
          <Link to={`/admin/colleges/${college.id}/edit`} className="btn-secondary">
            <Pencil className="h-4 w-4" aria-hidden /> Edit college
          </Link>
          {status === 'published' && college.slug && (
            <Link to={`/colleges/${college.slug}`} className="btn-secondary">
              View public profile <ExternalLink className="h-4 w-4" aria-hidden />
            </Link>
          )}
        </div>
      </div>

      {msg && (
        <p className="mt-4 rounded-xl border border-green-200 bg-green-50 px-4 py-3 text-sm text-green-900" role="status">
          {msg}
        </p>
      )}

      <Card className="mt-6">
        <CardHeader
          title="Review actions"
          subtitle="Verify details, documents, government records and duplicates before deciding. Every decision is recorded in the approval history."
        />
        <CardContent>
          <div className="flex flex-wrap gap-2 [&>button]:flex-1 sm:[&>button]:flex-none">
            {canApprove && (
              <Button disabled={act.isPending} onClick={() => openAction('approve')}>
                <CheckCircle2 className="h-4 w-4" aria-hidden /> Approve and publish
              </Button>
            )}
            {canRequestInfo && (
              <Button variant="outline" disabled={act.isPending} onClick={() => openAction('request-info')}>
                <Info className="h-4 w-4" aria-hidden /> Request information
              </Button>
            )}
            {canReject && (
              <Button variant="danger" disabled={act.isPending} onClick={() => openAction('reject')}>
                <XCircle className="h-4 w-4" aria-hidden /> Reject
              </Button>
            )}
            {canSuspend && (
              <Button variant="danger" disabled={act.isPending} onClick={() => openAction('suspend')}>
                <Ban className="h-4 w-4" aria-hidden /> Suspend
              </Button>
            )}
            {canReinstate && (
              <Button disabled={act.isPending} onClick={() => openAction('reinstate')}>
                <RotateCcw className="h-4 w-4" aria-hidden /> Reinstate
              </Button>
            )}
            {!canApprove && !canSuspend && !canReinstate && (
              <p className="text-sm text-muted">
                No review action is available for a college in “{collegeStatusLabel(status)}” status.
              </p>
            )}
          </div>
          {college.review_reason && (
            <p className="mt-3 rounded-xl bg-slate-50 px-4 py-3 text-sm text-ink">
              <span className="font-semibold">Latest review note:</span> {college.review_reason}
            </p>
          )}
        </CardContent>
      </Card>

      <div className="mt-6 grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader title="College details" />
          <CardContent>
            <dl className="divide-y divide-slate-50">
              <DetailRow label="Type">{text(college.type) ?? '—'}</DetailRow>
              {stream && <DetailRow label="Stream">{stream}</DetailRow>}
              <DetailRow label="Affiliation">{text(college.affiliation) ?? '—'}</DetailRow>
              <DetailRow label="Established">
                {college.established_year != null ? String(college.established_year) : '—'}
              </DetailRow>
              <DetailRow label="Website">
                {text(college.website) && safeExternalUrl(college.website) ? (
                  <a href={safeExternalUrl(college.website)!} target="_blank" rel="noreferrer" className="break-all font-medium text-royal hover:underline">
                    {String(college.website)}
                  </a>
                ) : (
                  text(college.website) ?? '—'
                )}
              </DetailRow>
              <DetailRow label="Email">{text(college.email) ?? '—'}</DetailRow>
              <DetailRow label="Phone">{text(college.phone) ?? '—'}</DetailRow>
              {text(college.address) && <DetailRow label="Address">{String(college.address)}</DetailRow>}
              {text(college.naac_grade) && <DetailRow label="NAAC grade">{String(college.naac_grade)}</DetailRow>}
              {college.nirf_rank != null && <DetailRow label="NIRF rank">#{String(college.nirf_rank)}</DetailRow>}
              {text(college.description) && (
                <DetailRow label="Description">
                  <span className="whitespace-pre-wrap">{String(college.description)}</span>
                </DetailRow>
              )}
            </dl>
          </CardContent>
        </Card>

        <div className="space-y-6">
          <Card>
            <CardHeader title="Intake information" subtitle="How this college entered the review queue." />
            <CardContent>
              <dl className="divide-y divide-slate-50">
                <DetailRow label="Channel">{channelLabel(college.intake_channel)}</DetailRow>
                <DetailRow label="Submitted">
                  {college.submitted_at ? formatDate(college.submitted_at) : '—'}
                </DetailRow>
                <DetailRow label="Submitted by">
                  {college.submitted_by ? (
                    <span className="break-all font-mono text-xs">{college.submitted_by}</span>
                  ) : (
                    '—'
                  )}
                </DetailRow>
                <DetailRow label="Source">{text(college.source_name) ?? '—'}</DetailRow>
                {submissionMessage && (
                  <DetailRow label="Owner’s message">
                    <span className="whitespace-pre-wrap">{submissionMessage}</span>
                  </DetailRow>
                )}
              </dl>
            </CardContent>
          </Card>

          <Card>
            <CardHeader title="Supporting documents" subtitle="Uploaded by the submitter for verification." />
            <CardContent>
              <DocumentList documents={college.submission_documents} />
            </CardContent>
          </Card>
        </div>
      </div>

      <Card className="mt-6">
        <CardHeader
          title="Possible duplicates"
          subtitle="Existing colleges with a similar name/location. Check these before approving — approving a duplicate creates two public listings for one institution."
        />
        <CardContent>
          {duplicates.length === 0 ? (
            <p className="flex items-center gap-2 text-sm text-muted">
              <Copy className="h-4 w-4" aria-hidden /> No duplicate candidates were found.
            </p>
          ) : (
            <ul className="divide-y divide-slate-100">
              {duplicates.map((d) => (
                <li key={d.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
                  <div className="min-w-0 flex-1">
                    <p className="break-words font-semibold text-ink">{d.name}</p>
                    <p className="text-sm text-muted">
                      {[d.city, d.state].filter(Boolean).join(', ') || 'Location not provided'}
                    </p>
                  </div>
                  <span className="flex shrink-0 flex-wrap items-center justify-end gap-2">
                    <CollegeStatusPill status={d.status} />
                    <Link to={`/admin/review/${d.id}`}>
                      <Button variant="outline" size="sm">Open in review</Button>
                    </Link>
                  </span>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>

      <Card className="mt-6">
        <CardHeader title="Approval history" subtitle="Every review decision recorded for this college." />
        <CardContent>
          {history.length === 0 ? (
            <p className="flex items-center gap-2 text-sm text-muted">
              <History className="h-4 w-4" aria-hidden /> No approval history yet.
            </p>
          ) : (
            <ol className="relative space-y-4 border-l border-slate-200 pl-5">
              {history.map((h) => (
                <li key={h.id} className="relative">
                  <span className="absolute -left-[27px] top-1 h-3 w-3 rounded-full border-2 border-white bg-[#1E2A78]" aria-hidden />
                  <p className="text-sm font-semibold text-ink">
                    {historyActionLabel(h.action)}
                    {(h.from_status || h.to_status) && (
                      <span className="ml-2 font-normal text-muted">
                        {h.from_status ? collegeStatusLabel(h.from_status) : '—'} →{' '}
                        {h.to_status ? collegeStatusLabel(h.to_status) : '—'}
                      </span>
                    )}
                  </p>
                  <p className="text-xs text-muted">
                    {h.created_at ? formatDate(h.created_at) : ''}
                    {h.actor_id ? ` · by ${h.actor_id.slice(0, 8)}…` : ''}
                  </p>
                  {h.reason && <p className="mt-1 whitespace-pre-wrap break-words text-sm text-ink">{h.reason}</p>}
                </li>
              ))}
            </ol>
          )}
        </CardContent>
      </Card>

      {pending && (
        <ActionDialog
          open
          title={dialogConfig[pending].title}
          description={dialogConfig[pending].description}
          confirmLabel={dialogConfig[pending].confirmLabel}
          confirmVariant={dialogConfig[pending].danger ? 'danger' : 'primary'}
          requireText={dialogConfig[pending].requireText}
          textLabel={dialogConfig[pending].textLabel}
          textPlaceholder={dialogConfig[pending].textPlaceholder}
          busy={act.isPending}
          error={actionError}
          onClose={() => setPending(null)}
          onConfirm={(textValue) => act.mutate({ action: pending, text: textValue })}
        />
      )}
    </div>
  )
}
