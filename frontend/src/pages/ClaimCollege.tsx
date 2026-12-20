// /claim-college — an authorised representative claims ownership of an
// already-listed college. Reachable directly (search + pick) or preselected
// via /claim-college?collegeId=<id> (the CollegeDetail "Claim this college"
// entry point also passes name/city/state for display). Approving a claim
// grants college-admin access to manage the profile; it does not change
// the college's listing approval status.
import { useEffect, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { CheckCircle2, KeyRound, Loader2, Search, ShieldCheck } from 'lucide-react'
import { api, ApiClientError } from '../lib/api'
import { approvalApi, type SubmissionDocument } from '../lib/apiApproval'
import { useAuth } from '../context/AuthContext'
import { DocumentUploader } from '../components/ApprovalWidgets'
import { ErrorState } from '../components/ErrorState'
import { LoadingSkeleton } from '../components/LoadingSkeleton'
import { Button } from '../components/ui/button'
import { Input, Textarea } from '../components/ui/input'
import { Card, CardContent, CardHeader } from '../components/ui/card'

interface SelectedCollege {
  id: string
  name: string
  city?: string
  state?: string
}

export function ClaimCollegePage() {
  const { getToken } = useAuth()
  const queryClient = useQueryClient()
  const [searchParams] = useSearchParams()
  const preselectedId = searchParams.get('collegeId')

  const [selected, setSelected] = useState<SelectedCollege | null>(
    preselectedId
      ? {
          id: preselectedId,
          name: searchParams.get('name') || 'Selected college',
          city: searchParams.get('city') || undefined,
          state: searchParams.get('state') || undefined,
        }
      : null,
  )
  const [searchText, setSearchText] = useState('')
  const [debouncedQ, setDebouncedQ] = useState('')
  const [message, setMessage] = useState('')
  const [documents, setDocuments] = useState<SubmissionDocument[]>([])
  const [unresolvedUploads, setUnresolvedUploads] = useState(0)
  const [formError, setFormError] = useState<string | null>(null)
  const [claimedName, setClaimedName] = useState<string | null>(null)

  useEffect(() => {
    const t = setTimeout(() => setDebouncedQ(searchText.trim()), 400)
    return () => clearTimeout(t)
  }, [searchText])

  const results = useQuery({
    queryKey: ['claim-college-search', debouncedQ],
    queryFn: () => api.listColleges({ q: debouncedQ, limit: 10, page: 1 }),
    enabled: debouncedQ.length >= 2 && !selected,
  })

  const submit = useMutation({
    mutationFn: async () => {
      if (!selected) throw new Error('Select the college you want to claim first.')
      const token = await getToken()
      if (!token) throw new ApiClientError('Log in to claim a college.', 401)
      return approvalApi.createClaim(token, {
        college_id: selected.id,
        message: message.trim() ? message.trim() : undefined,
        documents: documents.length > 0 ? documents : undefined,
      })
    },
    onSuccess: async (res) => {
      setClaimedName(res.claim?.college_name ?? selected?.name ?? 'this college')
      await queryClient.invalidateQueries({ queryKey: ['my-claims'] })
      window.scrollTo({ top: 0, behavior: 'smooth' })
    },
    onError: (e) => {
      if (e instanceof ApiClientError && e.status === 409) {
        setFormError(
          'You already have a pending claim for this college. Track it under My submissions — there is no need to submit another one.',
        )
      } else {
        setFormError(e instanceof Error ? e.message : 'Your claim could not be sent. Please try again.')
      }
    },
  })

  if (claimedName) {
    return (
      <div className="container-x py-8">
        <Card className="mx-auto max-w-2xl">
          <CardContent className="py-8 text-center">
            <span className="mx-auto flex h-14 w-14 items-center justify-center rounded-full bg-green-100 text-green-700">
              <CheckCircle2 className="h-7 w-7" aria-hidden />
            </span>
            <h1 className="mt-4 break-words text-2xl font-bold tracking-tight text-slate-900">
              Claim submitted for “{claimedName}”
            </h1>
            <p className="mx-auto mt-2 max-w-md text-sm leading-relaxed text-slate-600">
              A super admin will verify your documents before granting college-admin access. If
              more information is needed, you will see the request under My submissions.
            </p>
            <div className="mt-6 flex flex-wrap justify-center gap-2 [&>*]:flex-1 sm:[&>*]:flex-none">
              <Link to="/my-submissions" className="btn-primary">View my submissions</Link>
              <Link to="/explore" className="btn-secondary">Browse colleges</Link>
            </div>
          </CardContent>
        </Card>
      </div>
    )
  }

  return (
    <div className="container-x py-8">
      <div className="mx-auto max-w-3xl">
        <p className="text-xs font-semibold uppercase tracking-wider text-royal">For college owners</p>
        <h1 className="mt-1 text-2xl font-bold tracking-tight text-slate-900">Claim your college</h1>
        <p className="mt-1 text-slate-600">
          If your institution is already listed on College360, claim the profile to manage it.
          College not listed yet?{' '}
          <Link to="/submit-college" className="font-medium text-royal hover:underline">
            Submit your college
          </Link>{' '}
          for admin review instead.
        </p>

        <div className="mt-4 flex gap-3 rounded-xl border border-blue-200 bg-blue-50 px-4 py-3 text-sm text-blue-900">
          <ShieldCheck className="mt-0.5 h-5 w-5 shrink-0" aria-hidden />
          <p>
            Claims are verified by a super admin. An approved claim grants you college-admin
            access to manage the profile — it does not by itself change the college’s listing
            approval status.
          </p>
        </div>

        <Card className="mt-6">
          <CardHeader title="1. Find your college" subtitle="Search the approved public listings." />
          <CardContent>
            {selected ? (
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-green-200 bg-green-50 px-4 py-3">
                <div className="min-w-0 flex-1 basis-full sm:basis-auto">
                  <p className="break-words font-semibold text-ink">{selected.name}</p>
                  <p className="text-sm text-muted">
                    {[selected.city, selected.state].filter(Boolean).join(', ') ||
                      'Preselected from the college profile page'}
                  </p>
                </div>
                <Button
                  variant="outline"
                  size="sm"
                  className="w-full sm:w-auto"
                  onClick={() => {
                    setSelected(null)
                    setFormError(null)
                  }}
                >
                  Choose a different college
                </Button>
              </div>
            ) : (
              <>
                <div className="relative">
                  <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" aria-hidden />
                  <Input
                    value={searchText}
                    onChange={(e) => setSearchText(e.target.value)}
                    placeholder="Search by college name, city or state…"
                    aria-label="Search colleges to claim"
                    className="pl-9"
                  />
                </div>
                {debouncedQ.length < 2 ? (
                  <p className="mt-3 text-sm text-muted">Type at least 2 characters to search.</p>
                ) : results.isPending ? (
                  <div className="mt-4"><LoadingSkeleton lines={3} /></div>
                ) : results.isError ? (
                  <div className="mt-4">
                    <ErrorState error={results.error} onRetry={() => results.refetch()} title="Could not search colleges" />
                  </div>
                ) : (results.data?.data ?? []).length === 0 ? (
                  <p className="mt-3 text-sm text-muted">
                    No approved college matches “{debouncedQ}”. If your college is not listed yet,{' '}
                    <Link to="/submit-college" className="font-medium text-royal hover:underline">
                      submit it for review
                    </Link>
                    .
                  </p>
                ) : (
                  <ul className="mt-3 divide-y divide-slate-100 rounded-xl border border-slate-200">
                    {(results.data?.data ?? []).map((c) => (
                      <li key={c.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                        <div className="min-w-0 flex-1 basis-full sm:basis-auto">
                          <p className="break-words font-semibold text-ink">{c.name}</p>
                          <p className="text-sm text-muted">{c.city}, {c.state}</p>
                        </div>
                        <Button
                          variant="outline"
                          size="sm"
                          className="w-full sm:w-auto"
                          onClick={() => {
                            setSelected({ id: c.id, name: c.name, city: c.city, state: c.state })
                            setFormError(null)
                          }}
                        >
                          Claim this college
                        </Button>
                      </li>
                    ))}
                  </ul>
                )}
              </>
            )}
          </CardContent>
        </Card>

        <Card className="mt-6">
          <CardHeader
            title="2. Prove you represent the college"
            subtitle="Tell the admin who you are and attach supporting documents."
          />
          <CardContent>
            <div className="grid gap-4">
              <div>
                <label htmlFor="cc-message" className="label">Message to the admin</label>
                <Textarea
                  id="cc-message"
                  rows={3}
                  value={message}
                  onChange={(e) => setMessage(e.target.value)}
                  placeholder="Your name, role at the college (e.g. Principal, Admission Officer) and official contact details."
                />
              </div>
              <DocumentUploader
                value={documents}
                onChange={setDocuments}
                getToken={getToken}
                onUnresolvedChange={setUnresolvedUploads}
                hint="PDF, JPG or PNG, up to 10 MB each — e.g. authorisation letter on college letterhead, ID card, affiliation/approval certificate."
              />
              {unresolvedUploads > 0 && (
                <p className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900" role="status">
                  A document is still uploading or failed to upload. Retry or remove it above before
                  submitting, so nothing is silently left out. Documents are optional — you can
                  remove a failed file and submit without it.
                </p>
              )}
              {formError && (
                <p className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-900" role="alert">
                  {formError}
                </p>
              )}
              <div className="flex flex-col items-stretch gap-3 sm:flex-row sm:flex-wrap sm:items-center">
                <Button
                  className="w-full sm:w-auto"
                  disabled={!selected || submit.isPending || unresolvedUploads > 0}
                  onClick={() => {
                    setFormError(null)
                    submit.mutate()
                  }}
                >
                  {submit.isPending ? (
                    <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
                  ) : (
                    <KeyRound className="h-4 w-4" aria-hidden />
                  )}
                  {submit.isPending ? 'Submitting claim…' : 'Submit claim for verification'}
                </Button>
                {!selected && <span className="text-sm text-muted">Select your college above first.</span>}
                <Link to="/my-submissions" className="text-sm font-medium text-royal hover:underline">
                  View my submissions
                </Link>
              </div>
            </div>
          </CardContent>
        </Card>
      </div>
    </div>
  )
}
