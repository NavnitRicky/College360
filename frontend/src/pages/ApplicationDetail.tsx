// /applications/:id — application detail: full details, document list +
// upload (signed URL → PUT → confirm), visual status timeline from the
// status history, withdraw action, and the Razorpay payment flow while
// the application is payment pending. A failed verification is never
// treated as paid.
import { useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  CheckCircle2,
  Circle,
  FileText,
  IndianRupee,
  Loader2,
  Upload,
} from 'lucide-react'
import { ApiClientError } from '../lib/api'
import {
  apiAdmissions,
  APPLICATION_STATUS_LABELS,
  loadRazorpayScript,
  openRazorpayCheckout,
  type ApplicationStatus,
} from '../lib/apiAdmissions'
import { formatDate } from '../lib/calculators'
import { useAuth } from '../context/AuthContext'
import { ErrorState } from '../components/ErrorState'
import { LoadingSkeleton } from '../components/LoadingSkeleton'
import { Badge } from '../components/ui/badge'
import { Button } from '../components/ui/button'
import { Card, CardContent, CardHeader } from '../components/ui/card'
import { Input, Select } from '../components/ui/input'

const STATUS_TONES: Record<ApplicationStatus, 'default' | 'blue' | 'amber' | 'violet' | 'cyan' | 'green' | 'red'> = {
  draft: 'default',
  submitted: 'blue',
  payment_pending: 'amber',
  under_review: 'violet',
  documents_required: 'amber',
  shortlisted: 'cyan',
  interview_scheduled: 'violet',
  offer_received: 'green',
  accepted: 'green',
  rejected: 'red',
  withdrawn: 'default',
}

const WITHDRAWABLE: ApplicationStatus[] = [
  'submitted',
  'payment_pending',
  'under_review',
  'documents_required',
  'shortlisted',
  'interview_scheduled',
  'offer_received',
]

const ACCEPTED_MIME = ['application/pdf', 'image/jpeg', 'image/png']
const MAX_BYTES = 10 * 1024 * 1024

function detailEntries(details: Record<string, unknown>): Array<[string, string]> {
  return Object.entries(details)
    .filter(([, v]) => v !== undefined && v !== null && v !== '')
    .map(([k, v]) => [k.replace(/_/g, ' '), String(v)])
}

export function ApplicationDetailPage() {
  const { id } = useParams<{ id: string }>()
  const navigate = useNavigate()
  const { getToken } = useAuth()
  const queryClient = useQueryClient()

  const [docType, setDocType] = useState('marksheet')
  const [docFile, setDocFile] = useState<File | null>(null)
  const [uploading, setUploading] = useState(false)
  const [uploadMsg, setUploadMsg] = useState<string | null>(null)
  const [uploadError, setUploadError] = useState<string | null>(null)
  const [confirmWithdraw, setConfirmWithdraw] = useState(false)
  const [withdrawing, setWithdrawing] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)
  const [payState, setPayState] = useState<'idle' | 'working' | 'error'>('idle')
  const [payError, setPayError] = useState<string | null>(null)
  const [paymentsNotConfigured, setPaymentsNotConfigured] = useState(false)

  const application = useQuery({
    queryKey: ['application', id],
    queryFn: async () => {
      const token = await getToken()
      if (!token) throw new ApiClientError('Log in to view this application.', 401)
      return apiAdmissions.getApplication(token, id!)
    },
    enabled: !!id,
    retry: false,
  })

  const app = application.data ?? null

  async function refresh() {
    await queryClient.invalidateQueries({ queryKey: ['application', id] })
  }

  async function uploadDocument() {
    if (!docFile || !app) return
    setUploadError(null)
    setUploadMsg(null)
    if (!ACCEPTED_MIME.includes(docFile.type)) {
      setUploadError('Only PDF, JPG and PNG documents are accepted.')
      return
    }
    if (docFile.size > MAX_BYTES) {
      setUploadError('Documents must be 10 MB or smaller.')
      return
    }
    setUploading(true)
    try {
      const token = await getToken()
      if (!token) throw new ApiClientError('Log in to upload documents.', 401)
      const { uploadUrl, path } = await apiAdmissions.requestUpload(token, app.id, {
        document_type: docType,
        file_name: docFile.name,
        file_size: docFile.size,
        mime_type: docFile.type,
      })
      // PUT the file straight to the signed Storage URL.
      const put = await fetch(uploadUrl, { method: 'PUT', headers: { 'Content-Type': docFile.type }, body: docFile })
      if (!put.ok) throw new Error('The file upload failed. Please try again.')
      await apiAdmissions.confirmDocument(token, app.id, {
        document_type: docType,
        path,
        file_name: docFile.name,
        file_size: docFile.size,
        mime_type: docFile.type,
      })
      setUploadMsg(`${docFile.name} uploaded.`)
      setDocFile(null)
      await refresh()
    } catch (e) {
      setUploadError(
        e instanceof ApiClientError ? e.message : 'The document upload failed. Please try again.',
      )
    } finally {
      setUploading(false)
    }
  }

  async function withdraw() {
    if (!app) return
    setActionError(null)
    setWithdrawing(true)
    try {
      const token = await getToken()
      if (!token) throw new ApiClientError('Log in to withdraw.', 401)
      await apiAdmissions.withdrawApplication(token, app.id)
      setConfirmWithdraw(false)
      await refresh()
    } catch (e) {
      setActionError(e instanceof ApiClientError ? e.message : 'Could not withdraw the application.')
    } finally {
      setWithdrawing(false)
    }
  }

  async function payFee() {
    if (!app) return
    setPayError(null)
    setPaymentsNotConfigured(false)
    setPayState('working')
    try {
      const token = await getToken()
      if (!token) throw new ApiClientError('Log in to pay.', 401)
      const order = await apiAdmissions.createPaymentOrder(token, app.id)
      if (!order.key_id) {
        setPaymentsNotConfigured(true)
        setPayState('error')
        return
      }
      await loadRazorpayScript()
      openRazorpayCheckout({
        keyId: order.key_id,
        orderId: order.order_id,
        amountPaise: order.amount,
        currency: order.currency,
        name: 'College360',
        description: `Application fee — ${app.college_name ?? 'college'}`,
        onSuccess: async (resp) => {
          try {
            const t = await getToken()
            if (!t) throw new ApiClientError('Log in to confirm the payment.', 401)
            const result = await apiAdmissions.verifyPayment(t, app.id, {
              razorpay_order_id: resp.razorpay_order_id,
              razorpay_payment_id: resp.razorpay_payment_id,
              razorpay_signature: resp.razorpay_signature,
            })
            if (result.verified) {
              setPayState('idle')
              await refresh()
            } else {
              setPayError('The payment could not be verified. Your application is still pending payment — no amount was marked as paid.')
              setPayState('error')
            }
          } catch (e) {
            setPayError(
              e instanceof ApiClientError
                ? e.message
                : 'The payment could not be verified. Your application is still pending payment — no amount was marked as paid.',
            )
            setPayState('error')
          }
        },
        onDismiss: () => setPayState('idle'),
      })
    } catch (e) {
      if (e instanceof ApiClientError && e.status === 503) {
        setPaymentsNotConfigured(true)
      } else {
        setPayError(e instanceof ApiClientError ? e.message : 'Could not start the payment. Please try again.')
      }
      setPayState('error')
    }
  }

  return (
    <div className="container-x py-8">
      <Link to="/applications" className="inline-flex min-h-10 items-center text-sm font-semibold text-royal hover:underline sm:min-h-0">
        ← My applications
      </Link>

      {application.isPending ? (
        <div className="mt-6"><LoadingSkeleton lines={6} /></div>
      ) : application.isError || !app ? (
        <div className="mt-6">
          <ErrorState error={application.error} onRetry={() => application.refetch()} title="Could not load this application" />
        </div>
      ) : (
        <>
          <div className="mt-4 flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0 flex-1 basis-60">
              <h1 className="break-words text-xl font-bold tracking-tight text-slate-900 sm:text-2xl">
                {app.college_slug ? (
                  <Link to={`/colleges/${app.college_slug}`} className="text-navy hover:text-royal">
                    {app.college_name ?? 'College'}
                  </Link>
                ) : (
                  (app.college_name ?? 'College')
                )}
                {app.course_name ? ` — ${app.course_name}` : ''}
              </h1>
              <p className="mt-1 break-all text-slate-600">
                {app.application_number}
                {app.created_at ? ` · Created ${formatDate(app.created_at)}` : ''}
              </p>
            </div>
            <Badge tone={STATUS_TONES[app.status]} className="shrink-0">{APPLICATION_STATUS_LABELS[app.status]}</Badge>
          </div>

          {actionError && (
            <p role="alert" className="mt-4 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{actionError}</p>
          )}

          {/* Payment pending */}
          {app.status === 'payment_pending' && (
            <Card className="mt-6">
              <CardHeader title="Application fee payment" subtitle="Pay the application fee to complete your submission." />
              <CardContent>
                {paymentsNotConfigured ? (
                  <p className="text-sm text-muted">
                    Payments are not configured yet, so the fee cannot be collected online right now. Your
                    application is saved as payment pending — check back later or contact the college directly.
                  </p>
                ) : (
                  <>
                    {payError && (
                      <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{payError}</p>
                    )}
                    <Button className="w-full sm:w-auto" onClick={payFee} disabled={payState === 'working'}>
                      {payState === 'working' && <Loader2 className="h-4 w-4 animate-spin" aria-hidden />}
                      <IndianRupee className="h-4 w-4" aria-hidden /> Pay application fee
                    </Button>
                  </>
                )}
              </CardContent>
            </Card>
          )}

          <div className="mt-6 grid min-w-0 gap-6 lg:grid-cols-2">
            {/* Details */}
            <Card>
              <CardHeader title="Application details" />
              <CardContent>
                <dl className="grid gap-3 text-sm sm:grid-cols-2">
                  {detailEntries(app.personal_details).map(([k, v]) => (
                    <div key={k}>
                      <dt className="break-words font-medium capitalize text-muted">{k}</dt>
                      <dd className="break-all text-ink">{v}</dd>
                    </div>
                  ))}
                </dl>
                <h3 className="mt-5 text-sm font-semibold text-ink">Academic details</h3>
                {detailEntries(app.academic_details).length === 0 ? (
                  <p className="mt-1 text-sm text-muted">No academic details provided.</p>
                ) : (
                  <dl className="mt-2 grid gap-3 text-sm sm:grid-cols-2">
                    {detailEntries(app.academic_details).map(([k, v]) => (
                      <div key={k}>
                        <dt className="break-words font-medium capitalize text-muted">{k}</dt>
                        <dd className="break-all text-ink">{v}</dd>
                      </div>
                    ))}
                  </dl>
                )}
                {app.status === 'draft' && (
                  <div className="mt-5 flex flex-wrap gap-2">
                    <Button variant="outline" size="sm" className="min-h-10 w-full sm:min-h-8 sm:w-auto" onClick={() => navigate(`/applications/new?college=${app.college_slug ?? ''}`)}>
                      Continue application
                    </Button>
                  </div>
                )}
              </CardContent>
            </Card>

            {/* Status timeline */}
            <Card>
              <CardHeader title="Status timeline" subtitle="Every status change on this application, in order." />
              <CardContent>
                {app.history.length === 0 ? (
                  <p className="text-sm text-muted">No status history yet.</p>
                ) : (
                  <ol className="relative space-y-5 border-l border-slate-200 pl-5">
                    {app.history.map((h, i) => {
                      const last = i === app.history.length - 1
                      return (
                        <li key={h.id} className="relative">
                          <span className="absolute -left-[27px] flex h-4 w-4 items-center justify-center rounded-full bg-white">
                            {last ? (
                              <CheckCircle2 className="h-4 w-4 text-green-600" aria-hidden />
                            ) : (
                              <Circle className="h-3 w-3 fill-slate-300 text-slate-300" aria-hidden />
                            )}
                          </span>
                          <p className="text-sm font-semibold text-ink">
                            {APPLICATION_STATUS_LABELS[h.to_status as ApplicationStatus] ?? h.to_status}
                          </p>
                          {h.note && <p className="break-words text-sm text-muted">{h.note}</p>}
                          {h.created_at && <p className="text-xs text-muted">{formatDate(h.created_at)}</p>}
                        </li>
                      )
                    })}
                  </ol>
                )}
              </CardContent>
            </Card>
          </div>

          {/* Documents */}
          <Card className="mt-6">
            <CardHeader
              title="Documents"
              subtitle="PDF, JPG or PNG, up to 10 MB each. Uploads go to private storage — only you and the college can see them."
            />
            <CardContent>
              {app.documents.length === 0 ? (
                <p className="text-sm text-muted">No documents uploaded yet.</p>
              ) : (
                <ul className="space-y-2">
                  {app.documents.map((d) => (
                    <li key={d.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-100 px-3 py-2 text-sm">
                      <span className="flex min-w-0 flex-1 flex-wrap items-center gap-2 break-all text-ink">
                        <FileText className="h-4 w-4 shrink-0 text-royal" aria-hidden />
                        {d.file_name}
                        <Badge tone="outline">{d.document_type}</Badge>
                      </span>
                      <span className="shrink-0 text-xs text-muted">
                        {(d.file_size / 1024).toFixed(0)} KB
                        {d.created_at ? ` · ${formatDate(d.created_at)}` : ''}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
              <div className="mt-4 grid gap-3 sm:grid-cols-[200px_1fr_auto] sm:items-end">
                <div>
                  <label className="label" htmlFor="doc-type">Document type</label>
                  <Select id="doc-type" value={docType} onChange={(e) => setDocType(e.target.value)}>
                    <option value="marksheet">Marksheet</option>
                    <option value="certificate">Certificate</option>
                    <option value="id_proof">ID proof</option>
                    <option value="photo">Photo</option>
                    <option value="category_certificate">Category certificate</option>
                    <option value="domicile">Domicile certificate</option>
                    <option value="other">Other</option>
                  </Select>
                </div>
                <div>
                  <label className="label" htmlFor="doc-file">File (PDF, JPG, PNG — max 10 MB)</label>
                  <Input
                    className="min-w-0"
                    id="doc-file"
                    type="file"
                    accept="application/pdf,image/jpeg,image/png"
                    onChange={(e) => setDocFile(e.target.files?.[0] ?? null)}
                  />
                </div>
                <Button className="w-full sm:w-auto" onClick={uploadDocument} disabled={!docFile || uploading}>
                  {uploading ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <Upload className="h-4 w-4" aria-hidden />}
                  {uploading ? 'Uploading…' : 'Upload'}
                </Button>
              </div>
              {uploadMsg && <p className="mt-3 text-sm font-medium text-green-700">{uploadMsg}</p>}
              {uploadError && (
                <p role="alert" className="mt-3 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{uploadError}</p>
              )}
            </CardContent>
          </Card>

          {/* Withdraw */}
          {WITHDRAWABLE.includes(app.status) && (
            <Card className="mt-6">
              <CardContent className="flex flex-wrap items-center justify-between gap-3">
                <p className="min-w-0 flex-1 basis-64 text-sm text-muted">
                  Withdrawing is final for this college and course — a withdrawn application blocks
                  re-application to the same college and course.
                </p>
                {confirmWithdraw ? (
                  <span className="flex w-full flex-wrap gap-2 sm:w-auto">
                    <Button variant="danger" size="sm" className="min-h-12 flex-1 px-3 sm:min-h-8 sm:flex-none" onClick={withdraw} disabled={withdrawing}>
                      {withdrawing ? 'Withdrawing…' : 'Yes, withdraw this application'}
                    </Button>
                    <Button variant="outline" size="sm" className="min-h-12 flex-1 sm:min-h-8 sm:flex-none" onClick={() => setConfirmWithdraw(false)}>
                      Keep it
                    </Button>
                  </span>
                ) : (
                  <Button variant="danger" size="sm" className="min-h-10 w-full sm:min-h-8 sm:w-auto" onClick={() => setConfirmWithdraw(true)}>
                    Withdraw application
                  </Button>
                )}
              </CardContent>
            </Card>
          )}
        </>
      )}
    </div>
  )
}
