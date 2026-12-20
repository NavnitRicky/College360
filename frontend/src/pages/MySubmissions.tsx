// /my-submissions — the signed-in owner's college submissions and ownership
// claims with their approval status. When an admin requests more
// information (info_requested), the owner can respond with a message and
// extra documents, which sends the record back to Pending review. Only
// "Approved" colleges are public.
import { useState } from 'react'
import { Link } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Building2, KeyRound, Loader2, Send } from 'lucide-react'
import { ApiClientError } from '../lib/api'
import {
  approvalApi,
  type MyClaim,
  type MySubmission,
  type SubmissionDocument,
} from '../lib/apiApproval'
import { formatDate } from '../lib/calculators'
import { useAuth } from '../context/AuthContext'
import {
  ClaimStatusPill,
  CollegeStatusPill,
  DocumentList,
  DocumentUploader,
} from '../components/ApprovalWidgets'
import { EmptyState } from '../components/EmptyState'
import { ErrorState } from '../components/ErrorState'
import { LoadingSkeleton } from '../components/LoadingSkeleton'
import { Button } from '../components/ui/button'
import { Textarea } from '../components/ui/input'
import { Card, CardContent, CardHeader } from '../components/ui/card'

/** Respond form shown when the admin requested more information. */
function RespondForm({
  kind,
  id,
  onDone,
}: {
  kind: 'submission' | 'claim'
  id: string
  onDone: () => Promise<void>
}) {
  const { getToken } = useAuth()
  const [message, setMessage] = useState('')
  const [documents, setDocuments] = useState<SubmissionDocument[]>([])
  const [unresolvedUploads, setUnresolvedUploads] = useState(0)
  const [error, setError] = useState<string | null>(null)
  const [sent, setSent] = useState(false)

  const respond = useMutation({
    mutationFn: async () => {
      if (!message.trim() && documents.length === 0) {
        throw new Error('Add a message or at least one document before responding.')
      }
      const token = await getToken()
      if (!token) throw new ApiClientError('Log in to respond.', 401)
      const input = {
        message: message.trim() ? message.trim() : undefined,
        documents: documents.length > 0 ? documents : undefined,
      }
      return kind === 'submission'
        ? approvalApi.respondToSubmission(token, id, input)
        : approvalApi.respondToClaim(token, id, input)
    },
    onSuccess: async () => {
      setSent(true)
      setError(null)
      await onDone()
    },
    onError: (e) =>
      setError(e instanceof Error ? e.message : 'Your response could not be sent. Please try again.'),
  })

  if (sent) {
    return (
      <p className="mt-3 rounded-xl border border-green-200 bg-green-50 px-4 py-3 text-sm text-green-900" role="status">
        Response sent — this is back in the admin’s review queue as Pending review.
      </p>
    )
  }

  return (
    <div className="mt-3 rounded-xl border border-blue-200 bg-blue-50/60 p-4">
      <p className="text-sm font-semibold text-ink">Respond to the admin</p>
      <div className="mt-2">
        <label htmlFor={`respond-${kind}-${id}`} className="label">Your message</label>
        <Textarea
          id={`respond-${kind}-${id}`}
          rows={3}
          value={message}
          onChange={(e) => setMessage(e.target.value)}
          placeholder="Answer the admin’s request, or explain the documents you are adding."
        />
      </div>
      <div className="mt-3">
        <DocumentUploader
          value={documents}
          onChange={setDocuments}
          getToken={getToken}
          onUnresolvedChange={setUnresolvedUploads}
          label="Additional documents (optional)"
        />
      </div>
      {unresolvedUploads > 0 && (
        <p className="mt-2 text-sm text-amber-800" role="status">
          A document is still uploading or failed — retry or remove it before sending your response.
        </p>
      )}
      {error && (
        <p className="mt-2 text-sm text-danger" role="alert">{error}</p>
      )}
      <Button
        size="sm"
        className="mt-3 w-full sm:w-auto"
        disabled={respond.isPending || unresolvedUploads > 0}
        onClick={() => respond.mutate()}
      >
        {respond.isPending ? (
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
        ) : (
          <Send className="h-4 w-4" aria-hidden />
        )}
        {respond.isPending ? 'Sending…' : 'Send response'}
      </Button>
    </div>
  )
}

function SubmissionCard({ s, onChanged }: { s: MySubmission; onChanged: () => Promise<void> }) {
  const needsResponse = s.status === 'info_requested'
  return (
    <div className="rounded-2xl border border-slate-200 p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <p className="break-words font-semibold text-ink">{s.name}</p>
          <p className="text-sm text-muted">
            {s.city}, {s.state}
            {s.submitted_at ? ` · Submitted ${formatDate(s.submitted_at)}` : ''}
          </p>
        </div>
        <CollegeStatusPill status={s.status} />
      </div>
      {s.status === 'published' && (
        <p className="mt-2 text-sm text-green-800">
          Approved — this college is now visible in Explore, search and public listings.
        </p>
      )}
      {s.status === 'pending_review' && (
        <p className="mt-2 text-sm text-muted">
          Waiting for admin verification. The listing stays private until it is approved.
        </p>
      )}
      {(needsResponse || s.status === 'rejected' || s.status === 'suspended') && s.review_reason && (
        <div
          className={`mt-3 rounded-xl border px-4 py-3 text-sm ${
            needsResponse
              ? 'border-blue-200 bg-blue-50 text-blue-900'
              : 'border-red-200 bg-red-50 text-red-900'
          }`}
        >
          <p className="font-semibold">
            {needsResponse ? 'Information requested by the admin' : 'Admin’s reason'}
          </p>
          <p className="mt-0.5 whitespace-pre-wrap break-words">{s.review_reason}</p>
        </div>
      )}
      {s.documents && s.documents.length > 0 && (
        <div className="mt-3">
          <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted">
            Supporting documents
          </p>
          <DocumentList documents={s.documents} />
        </div>
      )}
      {needsResponse && <RespondForm kind="submission" id={s.id} onDone={onChanged} />}
    </div>
  )
}

function ClaimCard({ c, onChanged }: { c: MyClaim; onChanged: () => Promise<void> }) {
  const needsResponse = c.status === 'info_requested'
  return (
    <div className="rounded-2xl border border-slate-200 p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <p className="break-words font-semibold text-ink">{c.college_name}</p>
          <p className="text-sm text-muted">
            Ownership claim{c.created_at ? ` · Submitted ${formatDate(c.created_at)}` : ''}
          </p>
        </div>
        <ClaimStatusPill status={c.status} />
      </div>
      {c.status === 'approved' && (
        <p className="mt-2 text-sm text-green-800">
          Approved — you have college-admin access to manage this profile.{' '}
          <Link to={`/admin/colleges/${c.college_id}/edit`} className="font-medium text-royal hover:underline">
            Edit the college profile
          </Link>
          .
        </p>
      )}
      {(needsResponse || c.status === 'rejected') && c.reason && (
        <div
          className={`mt-3 rounded-xl border px-4 py-3 text-sm ${
            needsResponse
              ? 'border-blue-200 bg-blue-50 text-blue-900'
              : 'border-red-200 bg-red-50 text-red-900'
          }`}
        >
          <p className="font-semibold">
            {needsResponse ? 'Information requested by the admin' : 'Admin’s reason'}
          </p>
          <p className="mt-0.5 whitespace-pre-wrap break-words">{c.reason}</p>
        </div>
      )}
      {needsResponse && <RespondForm kind="claim" id={c.id} onDone={onChanged} />}
    </div>
  )
}

export function MySubmissionsPage() {
  const { getToken } = useAuth()
  const queryClient = useQueryClient()

  const tokenOrThrow = async () => {
    const token = await getToken()
    if (!token) throw new ApiClientError('Log in to view your submissions.', 401)
    return token
  }

  const submissions = useQuery({
    queryKey: ['my-submissions'],
    queryFn: async () => approvalApi.mySubmissions(await tokenOrThrow()),
    retry: false,
  })
  const claims = useQuery({
    queryKey: ['my-claims'],
    queryFn: async () => approvalApi.myClaims(await tokenOrThrow()),
    retry: false,
  })

  const refreshSubmissions = async () => {
    await queryClient.invalidateQueries({ queryKey: ['my-submissions'] })
  }
  const refreshClaims = async () => {
    await queryClient.invalidateQueries({ queryKey: ['my-claims'] })
  }

  return (
    <div className="container-x py-8">
      <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-start sm:justify-between">
        <div className="min-w-0">
          <h1 className="break-words text-2xl font-bold tracking-tight text-slate-900">My submissions</h1>
          <p className="mt-1 text-slate-600">
            Colleges you submitted and ownership claims you made, with their approval status.
            Only approved colleges are public.
          </p>
        </div>
        <div className="flex w-full flex-wrap gap-2 sm:w-auto [&>*]:flex-1 sm:[&>*]:flex-none">
          <Link to="/submit-college" className="btn-primary">
            <Building2 className="h-4 w-4" aria-hidden /> Submit a college
          </Link>
          <Link to="/claim-college" className="btn-secondary">
            <KeyRound className="h-4 w-4" aria-hidden /> Claim a college
          </Link>
        </div>
      </div>

      <Card className="mt-6">
        <CardHeader
          title="College submissions"
          subtitle="New colleges you submitted for mandatory admin approval."
        />
        <CardContent>
          {submissions.isPending ? (
            <LoadingSkeleton lines={3} />
          ) : submissions.isError ? (
            <ErrorState
              error={submissions.error}
              onRetry={() => submissions.refetch()}
              title="Could not load your submissions"
            />
          ) : (submissions.data?.submissions ?? []).length === 0 ? (
            <EmptyState
              title="No college submissions yet"
              description="When you submit a college, it will appear here as Pending review until a super admin approves it."
              icon={<Building2 className="h-6 w-6" aria-hidden />}
              action={<Link to="/submit-college" className="btn-primary">Submit your college</Link>}
            />
          ) : (
            <div className="space-y-4">
              {submissions.data.submissions.map((s) => (
                <SubmissionCard key={s.id} s={s} onChanged={refreshSubmissions} />
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      <Card className="mt-6">
        <CardHeader
          title="Ownership claims"
          subtitle="Claims to manage an already-listed college. An approved claim grants college-admin access; it does not change the listing’s approval."
        />
        <CardContent>
          {claims.isPending ? (
            <LoadingSkeleton lines={3} />
          ) : claims.isError ? (
            <ErrorState
              error={claims.error}
              onRetry={() => claims.refetch()}
              title="Could not load your claims"
            />
          ) : (claims.data?.claims ?? []).length === 0 ? (
            <EmptyState
              title="No ownership claims yet"
              description="If your college is already listed on College360, claim the profile to manage it."
              icon={<KeyRound className="h-6 w-6" aria-hidden />}
              action={<Link to="/claim-college" className="btn-primary">Claim your college</Link>}
            />
          ) : (
            <div className="space-y-4">
              {claims.data.claims.map((c) => (
                <ClaimCard key={c.id} c={c} onChanged={refreshClaims} />
              ))}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  )
}
