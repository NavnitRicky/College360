// Shared widgets for the mandatory college approval workflow: status pills,
// the supporting-document uploader (owner submission / claim / respond
// forms), document download lists, and the reason/confirm dialog used by
// admin review actions. Built on the existing design system only.
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { CheckCircle2, FileText, Loader2, Trash2, TriangleAlert, Upload } from 'lucide-react'
import { ApiClientError } from '../lib/api'
import {
  ACCEPTED_DOCUMENT_MIME,
  MAX_DOCUMENT_BYTES,
  claimStatusLabel,
  claimStatusTone,
  collegeStatusLabel,
  collegeStatusTone,
  uploadSubmissionDocument,
  type SubmissionDocument,
} from '../lib/apiApproval'
import { Badge } from './ui/badge'
import { Button } from './ui/button'
import { Dialog } from './ui/dialog'
import { Textarea } from './ui/input'

export function CollegeStatusPill({ status }: { status: string | null | undefined }) {
  return <Badge tone={collegeStatusTone(status)}>{collegeStatusLabel(status)}</Badge>
}

export function ClaimStatusPill({ status }: { status: string | null | undefined }) {
  return <Badge tone={claimStatusTone(status)}>{claimStatusLabel(status)}</Badge>
}

/** Documents with download links when the backend provides them. */
export function DocumentList({ documents }: { documents?: SubmissionDocument[] | null }) {
  if (!documents || documents.length === 0) {
    return <p className="text-sm text-muted">No supporting documents attached.</p>
  }
  return (
    <ul className="space-y-1.5">
      {documents.map((d, i) => (
        <li key={`${d.storage_path}-${i}`} className="flex min-w-0 items-start gap-2 text-sm">
          <FileText className="h-4 w-4 shrink-0 text-muted" aria-hidden />
          {d.download_url ? (
            <a
              href={d.download_url}
              target="_blank"
              rel="noreferrer"
              className="min-w-0 break-all font-medium text-royal hover:underline"
            >
              {d.name}
            </a>
          ) : (
            <span className="min-w-0 break-all text-ink">{d.name}</span>
          )}
        </li>
      ))}
    </ul>
  )
}

interface PendingUpload {
  key: string
  file: File
  state: 'uploading' | 'failed'
  error?: string
}

/**
 * Multi-file supporting-document uploader. Files upload immediately via a
 * signed URL (PDF/JPG/PNG, max 10 MB — same rules as application
 * documents). Uploaded files are reported through onChange; files that
 * fail (including a 503 when document storage is not configured) stay
 * listed with the honest error and a retry/remove choice — they are never
 * silently dropped. onUnresolvedChange lets the parent block submit while
 * an upload is in flight or failed.
 */
export function DocumentUploader({
  value,
  onChange,
  getToken,
  onUnresolvedChange,
  label = 'Supporting documents (optional)',
  hint = 'PDF, JPG or PNG, up to 10 MB each — e.g. affiliation letter, AICTE/UGC approval, registration certificate. Documents help the admin verify your college faster.',
  uploadFn = uploadSubmissionDocument,
  optional = true,
}: {
  value: SubmissionDocument[]
  onChange: (docs: SubmissionDocument[]) => void
  getToken: () => Promise<string | null>
  onUnresolvedChange?: (count: number) => void
  label?: string
  hint?: string
  /** Upload endpoint — defaults to college-submission documents; Student
   *  Connect passes its own private-bucket uploader. */
  uploadFn?: (token: string, file: File) => Promise<SubmissionDocument>
  /** When false, the 503 message does not suggest submitting without docs. */
  optional?: boolean
}) {
  const [pending, setPending] = useState<PendingUpload[]>([])
  const [rejected, setRejected] = useState<string[]>([])
  const inputRef = useRef<HTMLInputElement>(null)
  const valueRef = useRef(value)
  valueRef.current = value
  const onChangeRef = useRef(onChange)
  onChangeRef.current = onChange

  useEffect(() => {
    onUnresolvedChange?.(pending.length)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pending.length])

  async function uploadOne(item: PendingUpload) {
    setPending((p) => p.map((x) => (x.key === item.key ? { ...x, state: 'uploading', error: undefined } : x)))
    try {
      const token = await getToken()
      if (!token) throw new ApiClientError('Log in to upload documents.', 401)
      const doc = await uploadFn(token, item.file)
      onChangeRef.current([...valueRef.current, doc])
      setPending((p) => p.filter((x) => x.key !== item.key))
    } catch (e) {
      const message =
        e instanceof ApiClientError && e.status === 503
          ? `Document storage is not configured yet, so “${item.file.name}” could not be uploaded (${e.message}). ${optional ? 'Retry later, or remove the file and submit without it — documents are optional.' : 'Please retry once storage is set up; your application needs this document for verification.'}`
          : e instanceof Error
            ? e.message
            : 'The document upload failed. Please try again.'
      setPending((p) => p.map((x) => (x.key === item.key ? { ...x, state: 'failed', error: message } : x)))
    }
  }

  function onPick(files: FileList | null) {
    if (!files || files.length === 0) return
    const problems: string[] = []
    const accepted: PendingUpload[] = []
    for (const file of Array.from(files)) {
      if (!ACCEPTED_DOCUMENT_MIME.includes(file.type)) {
        problems.push(`“${file.name}” was not added — only PDF, JPG and PNG documents are accepted.`)
      } else if (file.size > MAX_DOCUMENT_BYTES) {
        problems.push(`“${file.name}” was not added — documents must be 10 MB or smaller.`)
      } else {
        accepted.push({
          key: `${file.name}-${file.size}-${Date.now()}-${Math.random()}`,
          file,
          state: 'uploading',
        })
      }
    }
    setRejected(problems)
    if (accepted.length > 0) {
      setPending((p) => [...p, ...accepted])
      for (const item of accepted) void uploadOne(item)
    }
    if (inputRef.current) inputRef.current.value = ''
  }

  return (
    <div>
      <span className="label">{label}</span>
      <p className="mt-0.5 text-xs text-muted">{hint}</p>
      <div className="mt-2">
        <Button variant="outline" size="sm" className="w-full sm:w-auto" onClick={() => inputRef.current?.click()}>
          <Upload className="h-4 w-4" aria-hidden /> Add documents
        </Button>
        <input
          ref={inputRef}
          type="file"
          accept=".pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png"
          multiple
          className="hidden"
          aria-label={label}
          onChange={(e) => onPick(e.target.files)}
        />
      </div>
      {rejected.length > 0 && (
        <ul className="mt-2 space-y-1 text-sm text-danger" role="alert">
          {rejected.map((r, i) => (
            <li key={i}>{r}</li>
          ))}
        </ul>
      )}
      {(value.length > 0 || pending.length > 0) && (
        <ul className="mt-3 space-y-2">
          {value.map((d, i) => (
            <li
              key={`${d.storage_path}-${i}`}
              className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm sm:gap-3"
            >
              <span className="flex min-w-0 flex-1 items-center gap-2">
                <CheckCircle2 className="h-4 w-4 shrink-0 text-green-600" aria-hidden />
                <span className="truncate text-ink">{d.name}</span>
                <span className="shrink-0 text-xs text-muted">uploaded</span>
              </span>
              <Button
                variant="ghost"
                size="sm"
                className="shrink-0 text-danger hover:bg-red-50"
                aria-label={`Remove ${d.name}`}
                onClick={() => onChange(value.filter((_, j) => j !== i))}
              >
                <Trash2 className="h-4 w-4" aria-hidden /> Remove
              </Button>
            </li>
          ))}
          {pending.map((item) => (
            <li
              key={item.key}
              className={`rounded-xl border px-3 py-2 text-sm ${
                item.state === 'failed' ? 'border-red-200 bg-red-50' : 'border-slate-200 bg-white'
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2 sm:gap-3">
                <span className="flex min-w-0 flex-1 items-center gap-2">
                  {item.state === 'uploading' ? (
                    <Loader2 className="h-4 w-4 shrink-0 animate-spin text-muted" aria-hidden />
                  ) : (
                    <TriangleAlert className="h-4 w-4 shrink-0 text-danger" aria-hidden />
                  )}
                  <span className="truncate text-ink">{item.file.name}</span>
                  <span className="shrink-0 text-xs text-muted">
                    {item.state === 'uploading' ? 'uploading…' : 'upload failed'}
                  </span>
                </span>
                {item.state === 'failed' && (
                  <span className="flex shrink-0 flex-wrap gap-1">
                    <Button variant="outline" size="sm" onClick={() => void uploadOne(item)}>
                      Retry
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      className="text-danger hover:bg-red-50"
                      aria-label={`Remove ${item.file.name}`}
                      onClick={() => setPending((p) => p.filter((x) => x.key !== item.key))}
                    >
                      <Trash2 className="h-4 w-4" aria-hidden /> Remove
                    </Button>
                  </span>
                )}
              </div>
              {item.state === 'failed' && item.error && (
                <p className="mt-1.5 text-sm text-red-900" role="alert">
                  {item.error}
                </p>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

/**
 * Confirm dialog for admin review actions. When `requireText` is set the
 * confirm button stays disabled until a reason/message is entered — the
 * owner sees exactly this text.
 */
export function ActionDialog({
  open,
  title,
  description,
  confirmLabel,
  confirmVariant = 'primary',
  requireText,
  textLabel,
  textPlaceholder,
  busy,
  error,
  onClose,
  onConfirm,
  children,
  textHint = 'Required — this is shown to the college owner.',
}: {
  open: boolean
  title: string
  description?: ReactNode
  confirmLabel: string
  confirmVariant?: 'primary' | 'danger'
  requireText?: boolean
  textLabel?: string
  textPlaceholder?: string
  busy?: boolean
  error?: string | null
  onClose: () => void
  onConfirm: (text: string) => void
  children?: ReactNode
  textHint?: string
}) {
  const [text, setText] = useState('')
  useEffect(() => {
    if (open) setText('')
  }, [open])
  const canConfirm = !busy && (!requireText || text.trim().length > 0)
  return (
    <Dialog open={open} onClose={onClose} title={title}>
      {description && <div className="break-words text-sm leading-relaxed text-slate-600">{description}</div>}
      {children}
      {requireText && (
        <div className="mt-3">
          <label htmlFor="action-dialog-text" className="label">
            {textLabel ?? 'Reason'} *
          </label>
          <Textarea
            id="action-dialog-text"
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder={textPlaceholder}
            rows={3}
          />
          <p className="mt-1 text-xs text-muted">{textHint}</p>
        </div>
      )}
      {error && (
        <p className="mt-3 rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-900" role="alert">
          {error}
        </p>
      )}
      <div className="mt-4 flex flex-wrap justify-end gap-2 [&>button]:flex-1 sm:[&>button]:flex-none">
        <Button variant="outline" size="sm" disabled={busy} onClick={onClose}>
          Cancel
        </Button>
        <Button
          variant={confirmVariant}
          size="sm"
          disabled={!canConfirm}
          onClick={() => onConfirm(text.trim())}
        >
          {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : null}
          {confirmLabel}
        </Button>
      </div>
    </Dialog>
  )
}
