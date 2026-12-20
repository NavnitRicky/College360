// College reviews tab content (Phase 2 networking).
// Fetches GET /api/colleges/:slug/reviews: averages come from the backend
// `averages` object and are computed from REAL reviews only — when there
// are no reviews, the tab honestly says so and never invents an average.
// Logged-in users can write one review per college (backend 409 is
// surfaced honestly); each review shows category ratings, a verified-
// enrolment badge, a helpful toggle, report, and delete (own reviews only).
import { useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import { BadgeCheck, Camera, Flag, ShieldCheck, Star, ThumbsUp, Trash2 } from 'lucide-react'
import { api, ApiClientError } from '../lib/api'
import { useAuth } from '../context/AuthContext'
import { profileDisplayName } from './ConnectButton'
import { EmptyState } from '../components/EmptyState'
import { ErrorState } from '../components/ErrorState'
import { LoadingSkeleton } from '../components/LoadingSkeleton'
import { Pagination } from '../components/Pagination'
import { Button } from '../components/ui/button'
import { Input, Select, Textarea } from '../components/ui/input'
import { Badge } from '../components/ui/badge'
import { Dialog } from '../components/ui/dialog'
import { uploadReviewPhoto, type ProfileReview } from '../lib/apiCollegeProfile'

const PAGE_SIZE = 10

const CATEGORIES = [
  { key: 'rating_academics', label: 'Academics' },
  { key: 'rating_faculty', label: 'Faculty' },
  { key: 'rating_placements', label: 'Placements' },
  { key: 'rating_hostel', label: 'Hostel' },
  { key: 'rating_mess', label: 'Mess' },
  { key: 'rating_infrastructure', label: 'Infrastructure' },
  { key: 'rating_campus', label: 'Campus' },
  { key: 'rating_student_life', label: 'Campus life' },
  { key: 'rating_administration', label: 'Administration' },
] as const

type CategoryKey = (typeof CATEGORIES)[number]['key']

// Extra category ratings shown only when the backend actually sends them
// (not part of the write form until the API accepts them).
const EXTRA_CATEGORIES = [
  { key: 'rating_campus_life', label: 'Campus life', avgKey: 'campus_life' },
  { key: 'rating_admission_experience', label: 'Admission experience', avgKey: 'admission_experience' },
  { key: 'rating_admission', label: 'Admission experience', avgKey: 'admission' },
] as const

const reviewSchema = z.object({
  rating: z.number().int().min(1, 'Please choose an overall rating.').max(5),
  rating_academics: z.number().int().min(1).max(5).optional().nullable(),
  rating_faculty: z.number().int().min(1).max(5).optional().nullable(),
  rating_placements: z.number().int().min(1).max(5).optional().nullable(),
  rating_hostel: z.number().int().min(1).max(5).optional().nullable(),
  rating_mess: z.number().int().min(1).max(5).optional().nullable(),
  rating_infrastructure: z.number().int().min(1).max(5).optional().nullable(),
  rating_campus: z.number().int().min(1).max(5).optional().nullable(),
  rating_student_life: z.number().int().min(1).max(5).optional().nullable(),
  rating_administration: z.number().int().min(1).max(5).optional().nullable(),
  title: z.string().trim().max(200).optional(),
  body: z.string().trim().max(5000).optional(),
  academic_year: z.string().trim().max(20).optional(),
})

type ReviewValues = z.infer<typeof reviewSchema>

function Stars({ value, onChange, label }: { value: number; onChange?: (n: number) => void; label: string }) {
  return (
    <span className="inline-flex items-center gap-0.5" role="group" aria-label={label}>
      {[1, 2, 3, 4, 5].map((n) => (
        <button
          key={n}
          type="button"
          onClick={onChange ? () => onChange(n) : undefined}
          disabled={!onChange}
          aria-label={`${n} star${n === 1 ? '' : 's'}`}
          aria-pressed={onChange ? value === n : undefined}
          className={`inline-flex items-center justify-center rounded p-0.5 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 disabled:cursor-default ${onChange ? 'min-h-10 min-w-10' : ''}`}
        >
          <Star
            className={`h-5 w-5 ${n <= value ? 'fill-amber-400 text-amber-400' : 'text-slate-300'}`}
            aria-hidden
          />
        </button>
      ))}
    </span>
  )
}

function CategorySelect({
  label,
  value,
  onChange,
}: {
  label: string
  value: number | null | undefined
  onChange: (n: number | null) => void
}) {
  return (
    <div>
      <label className="label">{label}</label>
      <Select
        value={value == null ? '' : String(value)}
        onChange={(e) => onChange(e.target.value === '' ? null : Number(e.target.value))}
        aria-label={`${label} rating`}
      >
        <option value="">Not rated</option>
        {[1, 2, 3, 4, 5].map((n) => (
          <option key={n} value={n}>{n} / 5</option>
        ))}
      </Select>
    </div>
  )
}

/** Upload a photo to your own review (request-upload -> signed PUT -> confirm). */
function ReviewPhotoUpload({ reviewId }: { reviewId: string }) {
  const { getToken } = useAuth()
  const queryClient = useQueryClient()
  const fileRef = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const onFile = async (file: File | undefined) => {
    if (!file) return
    setError(null)
    setNote(null)
    if (!file.type.startsWith('image/')) {
      setError('Please choose an image file.')
      return
    }
    if (file.size > 5 * 1024 * 1024) {
      setError('Photo must be 5 MB or smaller.')
      return
    }
    const token = await getToken()
    if (!token) {
      setError('Please log in again to add a photo.')
      return
    }
    setBusy(true)
    try {
      await uploadReviewPhoto(token, reviewId, file)
      setNote('Photo added to your review.')
      await queryClient.invalidateQueries({ queryKey: ['college-reviews'] })
    } catch (e) {
      setError(e instanceof ApiClientError ? e.message : 'Photo could not be uploaded. Please try again.')
    } finally {
      setBusy(false)
      if (fileRef.current) fileRef.current.value = ''
    }
  }

  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <input
        ref={fileRef}
        type="file"
        accept="image/*"
        className="sr-only"
        aria-label="Add a photo to your review"
        onChange={(e) => void onFile(e.target.files?.[0])}
      />
      <Button variant="ghost" size="sm" disabled={busy} onClick={() => fileRef.current?.click()}>
        <Camera className="h-4 w-4" aria-hidden /> {busy ? 'Uploading…' : 'Add photo'}
      </Button>
      {note && <span className="text-xs font-semibold text-green-700" role="status">{note}</span>}
      {error && <span className="text-xs text-danger" role="alert">{error}</span>}
    </span>
  )
}

function ReviewCard({ review }: { review: ProfileReview }) {
  const { user, getToken } = useAuth()
  const queryClient = useQueryClient()
  const [helpfulCount, setHelpfulCount] = useState(review.helpful_count ?? 0)
  const [voted, setVoted] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [reportOpen, setReportOpen] = useState(false)
  const [reportReason, setReportReason] = useState('')
  const [reported, setReported] = useState(false)
  const [deleteOpen, setDeleteOpen] = useState(false)

  const requireLogin = async (): Promise<string | null> => {
    if (!user) return null
    return getToken()
  }

  const toggleHelpful = async () => {
    const token = await requireLogin()
    if (!token) return
    setBusy(true)
    setError(null)
    try {
      const res = await api.toggleHelpful(token, review.id)
      setHelpfulCount(res.helpful_count)
      setVoted(res.voted)
    } catch (e) {
      setError(e instanceof ApiClientError ? e.message : 'That did not work. Please try again.')
    } finally {
      setBusy(false)
    }
  }

  const deleteReview = async () => {
    const token = await requireLogin()
    if (!token) return
    setDeleteOpen(false)
    setBusy(true)
    try {
      await api.deleteReview(token, review.id)
      await queryClient.invalidateQueries({ queryKey: ['college-reviews'] })
    } catch (e) {
      setError(e instanceof ApiClientError ? e.message : 'Review could not be deleted. Please try again.')
    } finally {
      setBusy(false)
    }
  }

  const submitReport = async (e: React.FormEvent) => {
    e.preventDefault()
    const token = await requireLogin()
    if (!token || !reportReason.trim()) return
    setBusy(true)
    try {
      await api.reportReview(token, review.id, reportReason.trim())
      setReported(true)
      setReportOpen(false)
      setReportReason('')
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Report could not be sent. Please try again.')
      setReportOpen(false)
    } finally {
      setBusy(false)
    }
  }

  const isOwn = !!user && review.user_id === user.id
  const authorName = review.author ? profileDisplayName(review.author) : 'A student'
  const ratedCategories = CATEGORIES.filter((c) => review[c.key] != null)
  const extraCategories = EXTRA_CATEGORIES.filter(
    (c, i, arr) => review[c.key] != null && arr.findIndex((x) => x.label === c.label) === i,
  )
  const photos = (review.photos ?? []).filter((ph) => ph && (ph.image_url || ph.url))

  return (
    <article className="card p-4">
      <div className="flex flex-wrap items-center gap-2">
        <Stars value={review.rating} label="Overall rating" />
        <span className="font-semibold text-ink">{review.rating}/5</span>
        {review.verified_enrolment && (
          <Badge tone="green">
            <BadgeCheck className="h-3.5 w-3.5" aria-hidden /> Verified enrolment
          </Badge>
        )}
        {review.category && <Badge tone="outline">{review.category}</Badge>}
        <span className="ml-auto min-w-0 break-words text-sm text-muted">
          {review.author?.user_id ? (
            <Link to={`/network/${review.author.user_id}`} className="font-semibold text-royal hover:underline">
              {authorName}
            </Link>
          ) : (
            authorName
          )}
          {review.academic_year ? ` · ${review.academic_year}` : ''}
          {review.created_at ? ` · ${new Date(review.created_at).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })}` : ''}
        </span>
      </div>
      {ratedCategories.length > 0 && (
        <dl className="mt-3 grid grid-cols-1 gap-x-4 gap-y-1 text-sm min-[420px]:grid-cols-2 sm:grid-cols-3">
          {ratedCategories.map((c) => (
            <div key={c.key} className="flex items-center justify-between gap-2">
              <dt className="min-w-0 break-words text-muted">{c.label}</dt>
              <dd className="shrink-0 font-semibold text-ink">{review[c.key]}/5</dd>
            </div>
          ))}
          {extraCategories.map((c) => (
            <div key={c.key} className="flex items-center justify-between gap-2">
              <dt className="min-w-0 break-words text-muted">{c.label}</dt>
              <dd className="shrink-0 font-semibold text-ink">{review[c.key]}/5</dd>
            </div>
          ))}
        </dl>
      )}
      {ratedCategories.length === 0 && extraCategories.length > 0 && (
        <dl className="mt-3 grid grid-cols-1 gap-x-4 gap-y-1 text-sm min-[420px]:grid-cols-2 sm:grid-cols-3">
          {extraCategories.map((c) => (
            <div key={c.key} className="flex items-center justify-between gap-2">
              <dt className="min-w-0 break-words text-muted">{c.label}</dt>
              <dd className="shrink-0 font-semibold text-ink">{review[c.key]}/5</dd>
            </div>
          ))}
        </dl>
      )}
      {review.title && <p className="mt-2 break-words font-semibold text-ink">{review.title}</p>}
      {review.body && <p className="mt-1 whitespace-pre-wrap break-words text-sm leading-relaxed text-muted">{review.body}</p>}
      {photos.length > 0 && (
        <ul className="mt-3 grid grid-cols-3 gap-2 sm:grid-cols-4">
          {photos.map((ph, i) => (
            <li key={ph.id ?? i}>
              <a href={ph.image_url ?? ph.url ?? undefined} target="_blank" rel="noreferrer" className="block overflow-hidden rounded-xl border border-slate-200">
                <img
                  src={ph.image_url ?? ph.url ?? ''}
                  alt={ph.caption ?? 'Photo shared with this review'}
                  loading="lazy"
                  className="aspect-[4/3] w-full object-cover"
                />
              </a>
            </li>
          ))}
        </ul>
      )}
      <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-slate-100 pt-3">
        {user ? (
          <Button variant="ghost" size="sm" disabled={busy} onClick={toggleHelpful} aria-pressed={voted}>
            <ThumbsUp className={`h-4 w-4 ${voted ? 'fill-royal text-royal' : ''}`} aria-hidden />
            Helpful ({helpfulCount})
          </Button>
        ) : (
          <span className="flex items-center gap-1 px-2 py-1 text-sm text-muted">
            <ThumbsUp className="h-4 w-4" aria-hidden /> Helpful ({helpfulCount})
          </span>
        )}
        {user && !isOwn && !reported && (
          <Button variant="ghost" size="sm" onClick={() => setReportOpen(true)}>
            <Flag className="h-4 w-4" aria-hidden /> Report
          </Button>
        )}
        {reported && <span className="px-2 py-1 text-xs font-semibold text-green-700">Reported — thanks</span>}
        {isOwn && <ReviewPhotoUpload reviewId={review.id} />}
        {isOwn && (
          <Button variant="ghost" size="sm" disabled={busy} onClick={() => setDeleteOpen(true)} aria-label="Delete your review" className="ml-auto">
            <Trash2 className="h-4 w-4 text-danger" aria-hidden /> Delete
          </Button>
        )}
      </div>
      {error && (
        <p className="mt-2 text-sm text-danger" role="alert">{error}</p>
      )}
      <Dialog open={reportOpen} onClose={() => setReportOpen(false)} title="Report this review">
        <form onSubmit={submitReport} className="space-y-3">
          <p className="text-sm text-muted">Reports go to the College360 moderators.</p>
          <div>
            <label htmlFor={`review-report-${review.id}`} className="label">Reason</label>
            <Textarea
              id={`review-report-${review.id}`}
              value={reportReason}
              onChange={(e) => setReportReason(e.target.value)}
              placeholder="e.g. Spam, abusive language, false information…"
              maxLength={1000}
              required
            />
          </div>
          <Button type="submit" className="w-full sm:w-auto" disabled={busy || reportReason.trim().length === 0}>Send report</Button>
        </form>
      </Dialog>
      <Dialog open={deleteOpen} onClose={() => setDeleteOpen(false)} title="Delete your review?">
        <p className="text-sm text-muted">This cannot be undone. You will be able to write a new review afterwards.</p>
        <div className="mt-4 flex flex-wrap gap-2">
          <Button variant="danger" className="min-w-[140px] flex-1 sm:flex-none" disabled={busy} onClick={deleteReview}>
            {busy ? 'Deleting…' : 'Delete review'}
          </Button>
          <Button variant="outline" className="min-w-[120px] flex-1 sm:flex-none" onClick={() => setDeleteOpen(false)}>Cancel</Button>
        </div>
      </Dialog>
    </article>
  )
}

export function CollegeReviews({ slug }: { slug: string }) {
  const { user, getToken } = useAuth()
  const queryClient = useQueryClient()
  const [page, setPage] = useState(1)
  const [formError, setFormError] = useState<string | null>(null)
  const [formDone, setFormDone] = useState(false)
  const [createdReviewId, setCreatedReviewId] = useState<string | null>(null)

  const reviews = useQuery({
    queryKey: ['college-reviews', slug, page],
    queryFn: () => api.listCollegeReviews(slug, page, PAGE_SIZE),
  })

  const {
    register,
    handleSubmit,
    setValue,
    watch,
    reset,
    formState: { errors, isSubmitting },
  } = useForm<ReviewValues>({
    resolver: zodResolver(reviewSchema),
    defaultValues: { rating: 0, title: '', body: '', academic_year: '' },
  })
  const overall = watch('rating')

  const onSubmit = async (values: ReviewValues) => {
    setFormError(null)
    const token = await getToken()
    if (!token) return
    try {
      const created = await api.createCollegeReview(token, slug, {
        rating: values.rating,
        rating_academics: values.rating_academics ?? null,
        rating_faculty: values.rating_faculty ?? null,
        rating_placements: values.rating_placements ?? null,
        rating_hostel: values.rating_hostel ?? null,
        rating_mess: values.rating_mess ?? null,
        rating_infrastructure: values.rating_infrastructure ?? null,
        rating_campus: values.rating_campus ?? null,
        rating_student_life: values.rating_student_life ?? null,
        rating_administration: values.rating_administration ?? null,
        title: values.title?.trim() || null,
        body: values.body?.trim() || null,
        academic_year: values.academic_year?.trim() || null,
      })
      if (created?.id) setCreatedReviewId(created.id)
      reset({ rating: 0, title: '', body: '', academic_year: '' })
      setFormDone(true)
      setPage(1)
      await queryClient.invalidateQueries({ queryKey: ['college-reviews', slug] })
    } catch (e) {
      // 409: one review per user per college — surface the backend message.
      setFormError(e instanceof ApiClientError ? e.message : 'Review could not be submitted. Please try again.')
    }
  }

  const myReview = user
    ? (reviews.data?.data ?? []).find((r) => r.user_id === user.id)
    : undefined
  const averages = reviews.data?.averages
  const hasAnyReview = (reviews.data?.total ?? 0) > 0

  return (
    <div className="space-y-4">
      {/* Averages — from the backend object, computed from real reviews only */}
      {reviews.isPending ? (
        <LoadingSkeleton lines={2} />
      ) : reviews.isError ? (
        <ErrorState error={reviews.error} onRetry={() => reviews.refetch()} title="Could not load reviews" />
      ) : !hasAnyReview || !averages || averages.overall == null ? (
        <EmptyState
          title="No reviews yet"
          description="No student reviews have been published for this college. Reviews appear here once submitted."
        />
      ) : (
        <div className="card p-4">
          <p className="flex flex-wrap items-center gap-2 text-lg font-bold text-ink">
            <Star className="h-5 w-5 fill-amber-400 text-amber-400" aria-hidden />
            {averages.overall.toFixed(1)}/5
            <span className="text-sm font-medium text-muted">
              from {reviews.data!.total} review{reviews.data!.total === 1 ? '' : 's'}
            </span>
          </p>
          <dl className="mt-3 grid grid-cols-1 gap-x-4 gap-y-1 text-sm min-[420px]:grid-cols-2 sm:grid-cols-3">
            {CATEGORIES.map((c) => {
              const v = averages[c.key.replace('rating_', '') as keyof typeof averages] as number | null
              return v == null ? null : (
                <div key={c.key} className="flex items-center justify-between gap-2">
                  <dt className="min-w-0 break-words text-muted">{c.label}</dt>
                  <dd className="shrink-0 font-semibold text-ink">{v.toFixed(1)}/5</dd>
                </div>
              )
            })}
            {EXTRA_CATEGORIES.map((c) => {
              const v = (averages as unknown as Record<string, number | null | undefined>)[c.avgKey]
              return v == null ? null : (
                <div key={c.key} className="flex items-center justify-between gap-2">
                  <dt className="min-w-0 break-words text-muted">{c.label}</dt>
                  <dd className="shrink-0 font-semibold text-ink">{v.toFixed(1)}/5</dd>
                </div>
              )
            })}
          </dl>
        </div>
      )}

      {/* Review list */}
      {!reviews.isPending && !reviews.isError && hasAnyReview && (
        <>
          <div className="space-y-3">
            {(reviews.data!.data as ProfileReview[]).map((r) => (
              <ReviewCard key={r.id} review={r} />
            ))}
          </div>
          <Pagination page={page} totalPages={reviews.data!.totalPages} onPage={setPage} />
        </>
      )}

      {/* Write a review */}
      <div className="card p-4 sm:p-5">
        <h3 className="section-title">Write a review</h3>
        {formDone && (
          <p className="mt-2 text-sm font-medium text-green-700" role="status">
            Thank you — your review has been published.
          </p>
        )}
        {formDone && createdReviewId && (
          <p className="mt-2 flex flex-wrap items-center gap-2 text-sm text-muted">
            Add a campus photo to your review:
            <ReviewPhotoUpload reviewId={createdReviewId} />
          </p>
        )}
        <p className="mt-2 flex items-start gap-1.5 text-xs leading-relaxed text-muted">
          <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-royal" aria-hidden />
          Reviews are written by students and moderated by College360. A
          &ldquo;Verified enrolment&rdquo; badge means the reviewer&rsquo;s enrolment at this
          college was checked; unverified reviews are still shown and labelled
          by the absence of that badge. Use Report on any review that breaks
          the rules.
        </p>
        {!user ? (
          <p className="mt-2 text-sm text-muted">
            <Link to="/login" className="font-semibold text-royal hover:underline">Log in</Link> to write a review
            for this college.
          </p>
        ) : myReview ? (
          <p className="mt-2 text-sm text-muted">
            You have already reviewed this college — one review per student. You can delete your review above
            to write a new one.
          </p>
        ) : (
          <form onSubmit={handleSubmit(onSubmit)} className="mt-3 space-y-4" noValidate>
            <div>
              <span className="label">Overall rating *</span>
              <Stars value={overall ?? 0} onChange={(n) => setValue('rating', n, { shouldValidate: true })} label="Overall rating" />
              {errors.rating && <p className="mt-1 text-sm text-danger">{errors.rating.message}</p>}
            </div>
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {CATEGORIES.map((c) => (
                <CategorySelect
                  key={c.key}
                  label={c.label}
                  value={watch(c.key as CategoryKey) ?? null}
                  onChange={(n) => setValue(c.key as CategoryKey, n)}
                />
              ))}
            </div>
            <div>
              <label htmlFor="review-title" className="label">Title</label>
              <Input id="review-title" {...register('title')} placeholder="e.g. Great campus, average placements" maxLength={200} />
              {errors.title && <p className="mt-1 text-sm text-danger">{errors.title.message}</p>}
            </div>
            <div>
              <label htmlFor="review-body" className="label">Your review</label>
              <Textarea id="review-body" {...register('body')} placeholder="Share your experience…" maxLength={5000} rows={4} />
              {errors.body && <p className="mt-1 text-sm text-danger">{errors.body.message}</p>}
            </div>
            <div>
              <label htmlFor="review-year" className="label">Academic year</label>
              <Input id="review-year" {...register('academic_year')} placeholder="e.g. 2024-25" maxLength={20} className="w-full min-w-0 sm:w-48" />
            </div>
            <Button type="submit" className="w-full sm:w-auto" disabled={isSubmitting}>
              {isSubmitting ? 'Submitting…' : 'Submit review'}
            </Button>
            {formError && (
              <p className="text-sm text-danger" role="alert">{formError}</p>
            )}
          </form>
        )}
      </div>
    </div>
  )
}
