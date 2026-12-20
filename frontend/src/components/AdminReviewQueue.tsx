// Super-admin approval tabs: the college Review queue (mandatory approval —
// nothing is public until Approved) and the ownership Claims queue.
// Rendered inside pages/SuperAdmin.tsx; each college opens the review
// workspace at /admin/review/:collegeId.
import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { CheckCircle2, Flag, KeyRound, ListChecks, Search, TriangleAlert } from 'lucide-react'
import {
  approvalApi,
  channelLabel,
  flagLabel,
  INTAKE_CHANNELS,
  type AdminClaim,
  type BulkApproveResponse,
  type ReviewQueueRow,
} from '../lib/apiApproval'
import { formatDate } from '../lib/calculators'
import { ActionDialog, ClaimStatusPill, CollegeStatusPill, DocumentList } from './ApprovalWidgets'
import { EmptyState } from './EmptyState'
import { ErrorState } from './ErrorState'
import { LoadingSkeleton } from './LoadingSkeleton'
import { Pagination } from './Pagination'
import { Badge } from './ui/badge'
import { Button } from './ui/button'
import { Input, Select } from './ui/input'
import { Card, CardContent, CardHeader } from './ui/card'

const PAGE_LIMIT = 20

const STATUS_FILTERS = [
  { value: 'pending_review', label: 'Pending review' },
  { value: 'info_requested', label: 'Info requested' },
  { value: 'rejected', label: 'Rejected' },
  { value: 'suspended', label: 'Suspended' },
  { value: 'published', label: 'Approved' },
  { value: 'draft', label: 'Draft' },
  // Backend: omitted status defaults to pending_review; 'all' is the
  // explicit every-status filter.
  { value: 'all', label: 'All statuses' },
]

function isFlagged(row: ReviewQueueRow): boolean {
  return row.flagged === true || (row.flags?.length ?? 0) > 0
}

function bulkBlockReason(row: ReviewQueueRow): string | null {
  if (isFlagged(row)) return 'Flagged — open and review individually; flagged colleges cannot be bulk-approved.'
  if (row.status !== 'pending_review') return 'Only Pending review colleges can be bulk-approved.'
  return null
}

export function ReviewQueueTab({ tokenOrThrow }: { tokenOrThrow: () => Promise<string> }) {
  const queryClient = useQueryClient()
  const [status, setStatus] = useState('pending_review')
  const [channel, setChannel] = useState('')
  const [searchText, setSearchText] = useState('')
  const [q, setQ] = useState('')
  const [page, setPage] = useState(1)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [confirmBulk, setConfirmBulk] = useState(false)
  const [bulkResult, setBulkResult] = useState<BulkApproveResponse | null>(null)
  const [bulkNames, setBulkNames] = useState<Record<string, string>>({})
  const [msg, setMsg] = useState<string | null>(null)

  const queue = useQuery({
    queryKey: ['admin-review-queue', status, channel, q, page],
    queryFn: async () =>
      approvalApi.reviewQueue(await tokenOrThrow(), {
        status: status || undefined,
        channel: channel || undefined,
        q: q || undefined,
        page,
        limit: PAGE_LIMIT,
      }),
    retry: false,
  })

  const rows = queue.data?.colleges ?? []
  const total = queue.data?.total ?? 0
  const totalPages = Math.max(1, Math.ceil(total / (queue.data?.limit || PAGE_LIMIT)))
  const eligibleRows = useMemo(() => rows.filter((r) => bulkBlockReason(r) === null), [rows])
  const allEligibleSelected =
    eligibleRows.length > 0 && eligibleRows.every((r) => selected.has(r.id))

  const resetSelection = () => {
    setSelected(new Set())
    setBulkResult(null)
  }

  const bulkApprove = useMutation({
    mutationFn: async (ids: string[]) => approvalApi.bulkApprove(await tokenOrThrow(), ids),
    onSuccess: async (res) => {
      setConfirmBulk(false)
      setBulkResult(res)
      setSelected(new Set())
      setMsg(null)
      await queryClient.invalidateQueries({ queryKey: ['admin-review-queue'] })
      await queryClient.invalidateQueries({ queryKey: ['super-admin-overview'] })
      await queryClient.invalidateQueries({ queryKey: ['super-admin-colleges'] })
    },
    onError: (e) => {
      setConfirmBulk(false)
      setMsg(e instanceof Error ? e.message : 'Bulk approve failed. Please try again.')
    },
  })

  const toggleRow = (id: string, checked: boolean) => {
    setSelected((prev) => {
      const next = new Set(prev)
      if (checked) next.add(id)
      else next.delete(id)
      return next
    })
  }

  return (
    <Card>
      <CardHeader
        title="Review queue"
        subtitle="Every new college — admin manual, admin import, owner submission or government import — must be verified and approved here before it appears publicly. Only Approved colleges are visible in Explore and search."
      />
      <CardContent>
        <form
          className="mb-4 flex flex-wrap items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault()
            setQ(searchText.trim())
            setPage(1)
            resetSelection()
          }}
        >
          <div className="min-w-0 flex-1 basis-36 sm:flex-none sm:basis-auto">
            <label htmlFor="rq-status" className="label">Status</label>
            <Select
              id="rq-status"
              value={status}
              onChange={(e) => {
                setStatus(e.target.value)
                setPage(1)
                resetSelection()
              }}
            >
              {STATUS_FILTERS.map((s) => (
                <option key={s.label} value={s.value}>{s.label}</option>
              ))}
            </Select>
          </div>
          <div className="min-w-0 flex-1 basis-36 sm:flex-none sm:basis-auto">
            <label htmlFor="rq-channel" className="label">Intake channel</label>
            <Select
              id="rq-channel"
              value={channel}
              onChange={(e) => {
                setChannel(e.target.value)
                setPage(1)
                resetSelection()
              }}
            >
              <option value="">All channels</option>
              {INTAKE_CHANNELS.map((c) => (
                <option key={c.value} value={c.value}>{c.label}</option>
              ))}
            </Select>
          </div>
          <div className="relative w-full min-w-0 sm:w-auto">
            <label htmlFor="rq-search" className="label">Search</label>
            <Search className="pointer-events-none absolute bottom-3 left-3 h-4 w-4 text-muted" aria-hidden />
            <Input
              id="rq-search"
              value={searchText}
              onChange={(e) => setSearchText(e.target.value)}
              placeholder="College name, city or state…"
              className="w-full min-w-0 pl-9 sm:w-64"
            />
          </div>
          <Button type="submit" size="sm" className="w-full sm:w-auto">Search</Button>
          <div className="flex w-full flex-col items-stretch gap-2 sm:ml-auto sm:w-auto sm:flex-row sm:items-center">
            <span className="min-w-0 text-sm text-muted" aria-live="polite">
              {selected.size > 0 ? `${selected.size} selected` : 'Select unflagged pending colleges to bulk-approve'}
            </span>
            <Button
              size="sm"
              className="w-full sm:w-auto"
              disabled={selected.size === 0 || bulkApprove.isPending}
              onClick={() => {
                setBulkNames(Object.fromEntries(rows.map((r) => [r.id, r.name])))
                setConfirmBulk(true)
              }}
            >
              <CheckCircle2 className="h-4 w-4" aria-hidden />
              Bulk approve{selected.size > 0 ? ` (${selected.size})` : ''}
            </Button>
          </div>
        </form>

        {msg && (
          <p className="mb-4 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-900" role="alert">
            {msg}
          </p>
        )}

        {bulkResult && (
          <div className="mb-4 rounded-xl border border-green-200 bg-green-50 px-4 py-3 text-sm text-green-900" role="status">
            <p className="font-semibold">
              Bulk approve finished: {bulkResult.approved_count} approved, {bulkResult.skipped_count} skipped.
            </p>
            {bulkResult.results.some((r) => r.outcome !== 'approved') && (
              <ul className="mt-1 list-inside list-disc space-y-0.5">
                {bulkResult.results
                  .filter((r) => r.outcome !== 'approved')
                  .map((r) => (
                    <li key={r.id} className="break-words">
                      {bulkNames[r.id] ?? r.id}:{' '}
                      {r.outcome === 'skipped_flagged'
                        ? `skipped — flagged${r.flags?.length ? ` (${r.flags.map(flagLabel).join(', ')})` : ''}; review it individually`
                        : `error${r.error ? ` — ${r.error}` : ''}`}
                    </li>
                  ))}
              </ul>
            )}
            <button
              type="button"
              className="mt-1 font-medium text-royal hover:underline"
              onClick={() => setBulkResult(null)}
            >
              Dismiss
            </button>
          </div>
        )}

        {queue.isPending ? (
          <LoadingSkeleton lines={4} />
        ) : queue.isError ? (
          <ErrorState error={queue.error} onRetry={() => queue.refetch()} title="Could not load the review queue" />
        ) : rows.length === 0 ? (
          <EmptyState
            title="Nothing in this queue"
            description={
              status === 'pending_review'
                ? 'No colleges are waiting for review with these filters. New submissions and imports will appear here.'
                : 'No colleges match these filters.'
            }
            icon={<ListChecks className="h-6 w-6" aria-hidden />}
          />
        ) : (
          <>
            <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
              <table className="w-full min-w-[820px] text-left text-sm">
                <thead>
                  <tr className="border-b border-slate-100 text-muted">
                    <th className="px-4 py-3 font-medium">
                      <input
                        type="checkbox"
                        className="h-5 w-5 accent-[#1E2A78]"
                        aria-label="Select all bulk-approvable colleges on this page"
                        checked={allEligibleSelected}
                        disabled={eligibleRows.length === 0}
                        onChange={(e) =>
                          setSelected(e.target.checked ? new Set(eligibleRows.map((r) => r.id)) : new Set())
                        }
                      />
                    </th>
                    <th className="px-4 py-3 font-medium">College</th>
                    <th className="px-4 py-3 font-medium">Status</th>
                    <th className="px-4 py-3 font-medium">Channel</th>
                    <th className="px-4 py-3 font-medium">Submitted</th>
                    <th className="px-4 py-3 font-medium">Flags</th>
                    <th className="px-4 py-3 font-medium">Review</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row) => {
                    const blockReason = bulkBlockReason(row)
                    return (
                      <tr key={row.id} className="border-b border-slate-50 align-top">
                        <td className="px-4 py-3">
                          <input
                            type="checkbox"
                            className="h-5 w-5 accent-[#1E2A78]"
                            aria-label={`Select ${row.name} for bulk approve`}
                            checked={selected.has(row.id)}
                            disabled={blockReason !== null}
                            title={blockReason ?? undefined}
                            onChange={(e) => toggleRow(row.id, e.target.checked)}
                          />
                        </td>
                        <td className="px-4 py-3">
                          <Link
                            to={`/admin/review/${row.id}`}
                            className="font-semibold text-ink hover:text-royal hover:underline"
                          >
                            {row.name}
                          </Link>
                          <p className="text-muted">{row.city}, {row.state}</p>
                          {blockReason && row.status === 'pending_review' && (
                            <p className="mt-0.5 max-w-56 text-xs text-amber-700">{blockReason}</p>
                          )}
                        </td>
                        <td className="px-4 py-3"><CollegeStatusPill status={row.status} /></td>
                        <td className="px-4 py-3">
                          <span className="text-ink">{channelLabel(row.intake_channel)}</span>
                          {row.source_name && <p className="text-xs text-muted">{row.source_name}</p>}
                        </td>
                        <td className="px-4 py-3 text-muted">
                          {row.submitted_at ? formatDate(row.submitted_at) : '—'}
                          {row.submitted_by && (
                            <p className="font-mono text-xs">by {row.submitted_by.slice(0, 8)}…</p>
                          )}
                        </td>
                        <td className="px-4 py-3">
                          {(row.flags?.length ?? 0) > 0 ? (
                            <span className="flex flex-wrap gap-1">
                              {row.flags!.map((f) => (
                                <Badge key={f} tone="amber">
                                  <Flag className="h-3 w-3" aria-hidden /> {flagLabel(f)}
                                </Badge>
                              ))}
                            </span>
                          ) : row.flagged ? (
                            <Badge tone="amber">
                              <Flag className="h-3 w-3" aria-hidden /> Flagged
                            </Badge>
                          ) : (
                            <span className="text-muted">—</span>
                          )}
                        </td>
                        <td className="px-4 py-3">
                          <Link to={`/admin/review/${row.id}`}>
                            <Button variant="outline" size="sm">Review</Button>
                          </Link>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
            <p className="mt-2 text-sm text-muted">
              {total} college{total === 1 ? '' : 's'} in this view.
            </p>
            <Pagination
              page={page}
              totalPages={totalPages}
              onPage={(p) => {
                setPage(p)
                setSelected(new Set())
              }}
            />
          </>
        )}

        <ActionDialog
          open={confirmBulk}
          title="Bulk approve colleges?"
          description={
            <>
              <p>
                This approves <strong>{selected.size}</strong> selected college
                {selected.size === 1 ? '' : 's'} and makes {selected.size === 1 ? 'it' : 'them'}{' '}
                public immediately. Approval is recorded for each one.
              </p>
              <p className="mt-2 flex gap-2">
                <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" aria-hidden />
                Only unflagged Pending review colleges can be selected. Flagged colleges (for
                example possible duplicates) must be opened and reviewed individually — the server
                will skip any that became flagged in the meantime and report them back.
              </p>
            </>
          }
          confirmLabel={`Approve ${selected.size} college${selected.size === 1 ? '' : 's'}`}
          busy={bulkApprove.isPending}
          onClose={() => setConfirmBulk(false)}
          onConfirm={() => bulkApprove.mutate(Array.from(selected))}
        />
      </CardContent>
    </Card>
  )
}

// ---------------------------------------------------------------------------
// Claims queue
// ---------------------------------------------------------------------------

type ClaimAction = 'approve' | 'reject' | 'request-info'

const CLAIM_FILTERS = [
  // Backend: omitted status defaults to pending; 'all' = every claim.
  { value: 'all', label: 'All claims' },
  { value: 'pending', label: 'Pending review' },
  { value: 'info_requested', label: 'Info requested' },
  { value: 'approved', label: 'Approved' },
  { value: 'rejected', label: 'Rejected' },
]

export function ClaimsTab({ tokenOrThrow }: { tokenOrThrow: () => Promise<string> }) {
  const queryClient = useQueryClient()
  const [status, setStatus] = useState('all')
  const [pending, setPending] = useState<{ claim: AdminClaim; action: ClaimAction } | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [msg, setMsg] = useState<string | null>(null)

  const claims = useQuery({
    queryKey: ['admin-claims', status],
    queryFn: async () => approvalApi.adminClaims(await tokenOrThrow(), status),
    retry: false,
  })

  const act = useMutation({
    mutationFn: async (v: { claim: AdminClaim; action: ClaimAction; text: string }) => {
      const token = await tokenOrThrow()
      if (v.action === 'approve') return approvalApi.approveClaim(token, v.claim.id)
      if (v.action === 'reject') return approvalApi.rejectClaim(token, v.claim.id, v.text)
      return approvalApi.requestClaimInfo(token, v.claim.id, v.text)
    },
    onSuccess: async (_res, v) => {
      setPending(null)
      setActionError(null)
      setMsg(
        v.action === 'approve'
          ? `Claim approved — the claimant now has college-admin access to “${v.claim.college_name}”. The listing’s approval status is unchanged.`
          : v.action === 'reject'
            ? `Claim for “${v.claim.college_name}” rejected. The claimant can see your reason.`
            : `Information requested for the “${v.claim.college_name}” claim. The claimant can respond from My submissions.`,
      )
      await queryClient.invalidateQueries({ queryKey: ['admin-claims'] })
    },
    onError: (e) =>
      setActionError(e instanceof Error ? e.message : 'The action failed. Please try again.'),
  })

  const rows = claims.data?.claims ?? []
  const actionable = (c: AdminClaim) =>
    c.status === 'pending' || c.status === 'pending_review' || c.status === 'info_requested'

  return (
    <Card>
      <CardHeader
        title="Ownership claims"
        subtitle="Representatives claiming an already-listed college. Approving a claim grants that person college-admin access to manage the profile — it does not change the college’s listing approval, and a college can be approved and listed with no owner claim."
      />
      <CardContent>
        <div className="mb-4 flex flex-wrap items-end gap-2">
          <div className="w-full min-w-0 sm:w-auto">
            <label htmlFor="claims-status" className="label">Status</label>
            <Select id="claims-status" value={status} onChange={(e) => setStatus(e.target.value)}>
              {CLAIM_FILTERS.map((s) => (
                <option key={s.label} value={s.value}>{s.label}</option>
              ))}
            </Select>
          </div>
        </div>
        {msg && (
          <p className="mb-4 rounded-xl border border-green-200 bg-green-50 px-4 py-3 text-sm text-green-900" role="status">
            {msg}
          </p>
        )}
        {claims.isPending ? (
          <LoadingSkeleton lines={4} />
        ) : claims.isError ? (
          <ErrorState error={claims.error} onRetry={() => claims.refetch()} title="Could not load claims" />
        ) : rows.length === 0 ? (
          <EmptyState
            title="No claims here"
            description="Ownership claims from college representatives will appear here for verification."
            icon={<KeyRound className="h-6 w-6" aria-hidden />}
          />
        ) : (
          <div className="space-y-4">
            {rows.map((c) => (
              <div key={c.id} className="rounded-2xl border border-slate-200 p-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <Link
                      to={`/admin/review/${c.college_id}`}
                      className="break-words font-semibold text-ink hover:text-royal hover:underline"
                    >
                      {c.college_name}
                    </Link>
                    <p className="text-sm text-muted">
                      Claimant <span className="font-mono text-xs">{c.claimant_id.slice(0, 8)}…</span>
                      {c.created_at ? ` · ${formatDate(c.created_at)}` : ''}
                    </p>
                  </div>
                  <ClaimStatusPill status={c.status} />
                </div>
                {c.message && (
                  <p className="mt-2 whitespace-pre-wrap break-words rounded-xl bg-slate-50 px-4 py-3 text-sm text-ink">
                    {c.message}
                  </p>
                )}
                <div className="mt-3">
                  <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted">
                    Supporting documents
                  </p>
                  <DocumentList documents={c.documents} />
                </div>
                {actionable(c) ? (
                  <div className="mt-3 flex flex-wrap gap-2 [&>button]:flex-1 sm:[&>button]:flex-none">
                    <Button
                      size="sm"
                      disabled={act.isPending}
                      onClick={() => {
                        setActionError(null)
                        setPending({ claim: c, action: 'approve' })
                      }}
                    >
                      Approve claim
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={act.isPending}
                      onClick={() => {
                        setActionError(null)
                        setPending({ claim: c, action: 'request-info' })
                      }}
                    >
                      Request information
                    </Button>
                    <Button
                      size="sm"
                      variant="danger"
                      disabled={act.isPending}
                      onClick={() => {
                        setActionError(null)
                        setPending({ claim: c, action: 'reject' })
                      }}
                    >
                      Reject
                    </Button>
                  </div>
                ) : (
                  <p className="mt-3 text-sm text-muted">This claim has been decided.</p>
                )}
              </div>
            ))}
          </div>
        )}

        {pending && (
          <ActionDialog
            open
            title={
              pending.action === 'approve'
                ? `Approve claim for “${pending.claim.college_name}”?`
                : pending.action === 'reject'
                  ? `Reject claim for “${pending.claim.college_name}”?`
                  : `Request information — “${pending.claim.college_name}”`
            }
            description={
              pending.action === 'approve' ? (
                <p>
                  The claimant will get college-admin access to manage this profile. This does{' '}
                  <strong>not</strong> change the college’s listing approval — if the listing is
                  not approved yet, it stays out of public Explore until approved in the review
                  queue.
                </p>
              ) : pending.action === 'reject' ? (
                <p>The claimant will see your reason under My submissions.</p>
              ) : (
                <p>
                  The claimant will see your message under My submissions and can respond with more
                  details or documents.
                </p>
              )
            }
            confirmLabel={
              pending.action === 'approve'
                ? 'Approve claim'
                : pending.action === 'reject'
                  ? 'Reject claim'
                  : 'Send request'
            }
            confirmVariant={pending.action === 'reject' ? 'danger' : 'primary'}
            requireText={pending.action !== 'approve'}
            textLabel={pending.action === 'reject' ? 'Reason for rejection' : 'What information do you need?'}
            textPlaceholder={
              pending.action === 'reject'
                ? 'e.g. Documents do not show authorisation from the college.'
                : 'e.g. Please upload an authorisation letter on college letterhead.'
            }
            busy={act.isPending}
            error={actionError}
            onClose={() => setPending(null)}
            onConfirm={(text) => act.mutate({ claim: pending.claim, action: pending.action, text })}
          />
        )}
      </CardContent>
    </Card>
  )
}
