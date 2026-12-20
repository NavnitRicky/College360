// /roommates — roommate search (audit/redesign programme).
// Filter by college and maximum monthly budget, create / edit / close
// your own listings, and view a listing's detail with a way to contact
// the lister: start a conversation (needs an accepted connection — the
// backend says so with 403, which is shown honestly) or open their
// public profile. No fake listings: an empty result is an honest
// empty state.
import { useMemo, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Controller, useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import { Home, IndianRupee, MapPin, MessageSquare, Plus, User, X } from 'lucide-react'
import { api, ApiClientError } from '../lib/api'
import { formatBudgetRange, roommatesApi, type RoommateInput, type RoommateListing } from '../lib/apiRoommates'
import { useAuth } from '../context/AuthContext'
import { profileDisplayName, startConversation } from '../components/ConnectButton'
import { ProfileAvatar } from '../components/ProfileAvatar'
import { EmptyState } from '../components/EmptyState'
import { ErrorState } from '../components/ErrorState'
import { LoadingSkeleton } from '../components/LoadingSkeleton'
import { Pagination } from '../components/Pagination'
import { Button } from '../components/ui/button'
import { Input, Select, Textarea } from '../components/ui/input'
import { Badge } from '../components/ui/badge'
import { Dialog } from '../components/ui/dialog'

const PAGE_SIZE = 12

const toOptionalInt = (v: unknown) =>
  v === '' || v === undefined || v === null || Number.isNaN(Number(v)) ? undefined : Number(v)

const listingSchema = z
  .object({
    college_id: z.string().optional(),
    title: z.string().trim().min(1, 'Give your listing a title.').max(200),
    description: z.string().trim().max(2000).optional(),
    location: z.string().trim().max(300).optional(),
    budget_min: z.preprocess(toOptionalInt, z.number().int().min(0, 'Budget cannot be negative.').optional()),
    budget_max: z.preprocess(toOptionalInt, z.number().int().min(0, 'Budget cannot be negative.').optional()),
    looking_for: z.string().trim().max(1000).optional(),
    move_in_date: z.string().optional(),
  })
  .refine((v) => v.budget_max === undefined || v.budget_min === undefined || v.budget_max >= v.budget_min, {
    message: 'Maximum budget must be at least the minimum budget.',
    path: ['budget_max'],
  })

type ListingValues = z.infer<typeof listingSchema>

function formatBudget(listing: RoommateListing): string {
  return formatBudgetRange(listing)
}

function ListingForm({
  initial,
  onDone,
  onCancel,
}: {
  initial?: RoommateListing | null
  onDone: () => void
  onCancel: () => void
}) {
  const { getToken } = useAuth()
  const [error, setError] = useState<string | null>(null)
  const { control, register, handleSubmit, formState: { errors, isSubmitting } } = useForm<ListingValues>({
    resolver: zodResolver(listingSchema),
    defaultValues: {
      college_id: initial?.college_id ?? '',
      title: initial?.title ?? '',
      description: initial?.description ?? '',
      location: initial?.location ?? '',
      budget_min: initial?.budget_min ?? undefined,
      budget_max: initial?.budget_max ?? undefined,
      looking_for: initial?.looking_for ?? '',
      move_in_date: initial?.move_in_date ? initial.move_in_date.slice(0, 10) : '',
    },
  })

  const colleges = useQuery({
    queryKey: ['colleges', 'all-for-filter'],
    queryFn: () => api.listColleges({ limit: 100 }),
    staleTime: 5 * 60_000,
  })

  const submit = handleSubmit(async (v) => {
    setError(null)
    try {
      const token = await getToken()
      if (!token) throw new ApiClientError('Log in to post a listing.', 401)
      const input: RoommateInput = {
        college_id: v.college_id || null,
        title: v.title.trim(),
        description: v.description?.trim() || null,
        budget_min: v.budget_min ?? null,
        budget_max: v.budget_max ?? null,
        location: v.location?.trim() || null,
        looking_for: v.looking_for?.trim() || null,
        move_in_date: v.move_in_date || null,
      }
      if (initial) await roommatesApi.update(token, initial.id, input)
      else await roommatesApi.create(token, input)
      onDone()
    } catch (e) {
      setError(e instanceof ApiClientError ? e.message : 'The listing could not be saved. Please try again.')
    }
  })

  return (
    <form onSubmit={submit} className="space-y-4" noValidate>
      <div>
        <label htmlFor="rm-title" className="label">Title *</label>
        <Input id="rm-title" {...register('title')} placeholder="e.g. Looking for a roommate near campus" />
        {errors.title && <p className="mt-1 text-sm text-danger">{errors.title.message}</p>}
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <label htmlFor="rm-college" className="label">College</label>
          <Controller
            name="college_id"
            control={control}
            render={({ field }) => (
              <Select id="rm-college" value={field.value ?? ''} onChange={(e) => field.onChange(e.target.value)} onBlur={field.onBlur}>
                <option value="">No college selected</option>
                {(colleges.data?.data ?? []).map((c) => (
                  <option key={c.id} value={c.id}>{c.name}</option>
                ))}
              </Select>
            )}
          />
        </div>
        <div>
          <label htmlFor="rm-min" className="label">Min budget (₹ / month)</label>
          <Input id="rm-min" type="number" min={0} step={100} {...register('budget_min')} placeholder="e.g. 5000" />
          {errors.budget_min && <p className="mt-1 text-sm text-danger">{errors.budget_min.message}</p>}
        </div>
        <div>
          <label htmlFor="rm-max" className="label">Max budget (₹ / month)</label>
          <Input id="rm-max" type="number" min={0} step={100} {...register('budget_max')} placeholder="e.g. 8000" />
          {errors.budget_max && <p className="mt-1 text-sm text-danger">{errors.budget_max.message}</p>}
        </div>
        <div>
          <label htmlFor="rm-from" className="label">Move-in date</label>
          <Input id="rm-from" type="date" {...register('move_in_date')} />
        </div>
      </div>
      <div>
        <label htmlFor="rm-location" className="label">Location / area</label>
        <Input id="rm-location" {...register('location')} placeholder="e.g. Near the main gate, HSR Layout" />
      </div>
      <div>
        <label htmlFor="rm-looking" className="label">What are you looking for?</label>
        <Input id="rm-looking" {...register('looking_for')} placeholder="e.g. A quiet flatmate who keeps shared spaces tidy" />
      </div>
      <div>
        <label htmlFor="rm-desc" className="label">Description</label>
        <Textarea id="rm-desc" {...register('description')} placeholder="Room details, flatmates, house rules, what you are looking for…" maxLength={2000} />
      </div>
      {error && (
        <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-danger" role="alert">{error}</p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" className="flex-1 sm:flex-none" disabled={isSubmitting}>{isSubmitting ? 'Saving…' : initial ? 'Save changes' : 'Post listing'}</Button>
        <Button type="button" variant="outline" className="flex-1 sm:flex-none" onClick={onCancel}>Cancel</Button>
      </div>
    </form>
  )
}

function ListingDetail({
  listing,
  onClose,
}: {
  listing: RoommateListing
  onClose: () => void
}) {
  const { user, getToken } = useAuth()
  const navigate = useNavigate()
  const [contactError, setContactError] = useState<string | null>(null)
  const [contactBusy, setContactBusy] = useState(false)
  const isOwn = !!user && user.id === listing.user_id
  const lister = listing.lister ?? null

  const messageLister = async () => {
    setContactError(null)
    setContactBusy(true)
    try {
      const id = await startConversation(getToken, listing.user_id)
      navigate(`/messages/${id}`)
    } catch (e) {
      // 403 = no accepted connection yet: say so and offer Connect.
      if (e instanceof ApiClientError && e.status === 403) {
        setContactError('You need to connect with this person first — messaging unlocks once they accept your connection request.')
      } else {
        setContactError(e instanceof ApiClientError ? e.message : 'Could not start a conversation. Please try again.')
      }
    } finally {
      setContactBusy(false)
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <Badge tone={listing.status === 'open' ? 'green' : 'default'}>
          {listing.status === 'open' ? 'Open' : 'Closed'}
        </Badge>
        <span className="text-sm font-semibold text-slate-900">{formatBudget(listing)}</span>
      </div>
      {listing.description && (
        <p className="whitespace-pre-line break-words text-sm leading-relaxed text-slate-600">{listing.description}</p>
      )}
      <dl className="grid gap-3 text-sm sm:grid-cols-2">
        <div>
          <dt className="font-medium text-slate-600">College</dt>
          <dd className="break-words font-semibold text-slate-900">{listing.college_name ?? 'Not stated'}</dd>
        </div>
        <div>
          <dt className="font-medium text-slate-600">Location</dt>
          <dd className="break-words font-semibold text-slate-900">{listing.location ?? 'Not stated'}</dd>
        </div>
        <div>
          <dt className="font-medium text-slate-600">Move-in date</dt>
          <dd className="break-words font-semibold text-slate-900">
            {listing.move_in_date
              ? new Date(listing.move_in_date).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })
              : 'Not stated'}
          </dd>
        </div>
        {listing.looking_for && (
          <div>
            <dt className="font-medium text-slate-600">Looking for</dt>
            <dd className="break-words font-semibold text-slate-900">{listing.looking_for}</dd>
          </div>
        )}
        <div>
          <dt className="font-medium text-slate-600">Posted</dt>
          <dd className="break-words font-semibold text-slate-900">
            {listing.created_at ? new Date(listing.created_at).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : '—'}
          </dd>
        </div>
      </dl>

      <div className="rounded-2xl border border-slate-200 bg-slate-50 p-4">
        <p className="flex min-w-0 items-center gap-2 break-words text-sm font-semibold text-slate-900">
          <ProfileAvatar profile={lister} size="sm" />
          {lister ? profileDisplayName(lister) : 'Listing owner'}
        </p>
        {lister?.college_name && <p className="mt-1 break-words text-xs text-slate-600">{lister.college_name}</p>}
        {!isOwn && (
          <div className="mt-3 flex flex-wrap gap-2">
            {user ? (
              <>
                <Button size="sm" className="min-h-10 flex-1 sm:min-h-8 sm:flex-none" disabled={contactBusy} onClick={messageLister}>
                  <MessageSquare className="h-4 w-4" aria-hidden /> {contactBusy ? 'Opening…' : 'Message'}
                </Button>
                <Link to={`/network/${listing.user_id}`} className="flex-1 sm:flex-none">
                  <Button size="sm" variant="outline" className="min-h-10 w-full px-2 sm:min-h-8 sm:w-auto sm:px-3">View public profile</Button>
                </Link>
              </>
            ) : (
              <Link to="/login" className="w-full sm:w-auto">
                <Button size="sm" className="min-h-10 w-full sm:min-h-8 sm:w-auto">Log in to contact the lister</Button>
              </Link>
            )}
          </div>
        )}
        {contactError && (
          <p className="mt-3 text-sm text-danger" role="alert">
            {contactError}{' '}
            <Link to={`/network/${listing.user_id}`} className="font-semibold text-royal hover:underline">
              Go to their profile to connect
            </Link>
          </p>
        )}
      </div>

      <div className="flex justify-end">
        <Button variant="outline" size="sm" className="min-h-10 w-full sm:min-h-8 sm:w-auto" onClick={onClose}>
          <X className="h-4 w-4" aria-hidden /> Close
        </Button>
      </div>
    </div>
  )
}

export function RoommatesPage() {
  const { user, getToken } = useAuth()
  const queryClient = useQueryClient()
  const [collegeId, setCollegeId] = useState('')
  const [maxBudget, setMaxBudget] = useState('')
  const [page, setPage] = useState(1)
  const [showMineOnly, setShowMineOnly] = useState(false)
  const [formOpen, setFormOpen] = useState(false)
  const [editing, setEditing] = useState<RoommateListing | null>(null)
  const [detail, setDetail] = useState<RoommateListing | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)

  const filters = useMemo(
    () => ({
      college_id: collegeId || undefined,
      max_budget: maxBudget ? Number(maxBudget) : undefined,
      page,
      limit: PAGE_SIZE,
    }),
    [collegeId, maxBudget, page],
  )

  const listings = useQuery({
    queryKey: ['roommates', filters],
    queryFn: () => roommatesApi.list(filters),
  })

  const colleges = useQuery({
    queryKey: ['colleges', 'all-for-filter'],
    queryFn: () => api.listColleges({ limit: 100 }),
    staleTime: 5 * 60_000,
  })

  const refresh = () => queryClient.invalidateQueries({ queryKey: ['roommates'] })

  const all = listings.data?.data ?? []
  const visible = showMineOnly && user ? all.filter((l) => l.user_id === user.id) : all

  const resetFilters = () => {
    setCollegeId('')
    setMaxBudget('')
    setPage(1)
  }

  const runAction = async (action: 'close' | 'delete', listing: RoommateListing) => {
    setActionError(null)
    setBusyId(listing.id)
    try {
      const token = await getToken()
      if (!token) throw new ApiClientError('Log in to manage your listings.', 401)
      if (action === 'close') await roommatesApi.close(token, listing.id)
      else await roommatesApi.remove(token, listing.id)
      if (detail?.id === listing.id) setDetail(null)
      await refresh()
    } catch (e) {
      setActionError(e instanceof ApiClientError ? e.message : 'That did not work. Please try again.')
    } finally {
      setBusyId(null)
    }
  }

  const openForm = (listing?: RoommateListing | null) => {
    setEditing(listing ?? null)
    setFormOpen(true)
  }

  return (
    <div className="container-x py-8">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1 basis-64">
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">Find a roommate</h1>
          <p className="mt-1 text-slate-600">
            Students looking for flatmates near their college. Listings are posted by students — check
            the person&apos;s profile before you commit to anything.
          </p>
        </div>
        {user && (
          <Button className="w-full sm:w-auto" onClick={() => openForm(null)}>
            <Plus className="h-4 w-4" aria-hidden /> Post a listing
          </Button>
        )}
      </div>

      <div className="mt-6 grid gap-3 sm:grid-cols-[1fr_220px_auto_auto]">
        <Select
          value={collegeId}
          onChange={(e) => {
            setCollegeId(e.target.value)
            setPage(1)
          }}
          aria-label="Filter by college"
        >
          <option value="">All colleges</option>
          {(colleges.data?.data ?? []).map((c) => (
            <option key={c.id} value={c.id}>{c.name}</option>
          ))}
        </Select>
        <Input
          type="number"
          min={1}
          step={100}
          value={maxBudget}
          onChange={(e) => {
            setMaxBudget(e.target.value)
            setPage(1)
          }}
          placeholder="Max budget (₹ / month)"
          aria-label="Maximum monthly budget in rupees"
        />
        {user && (
          <label className="flex min-h-11 cursor-pointer items-center gap-2 rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-900 sm:min-h-0">
            <input
              type="checkbox"
              checked={showMineOnly}
              onChange={(e) => setShowMineOnly(e.target.checked)}
              className="h-5 w-5 shrink-0 accent-royal sm:h-4 sm:w-4"
            />
            My listings
          </label>
        )}
        {(collegeId !== '' || maxBudget !== '') && (
          <Button variant="ghost" size="sm" className="min-h-10 sm:min-h-8" onClick={resetFilters}>Clear filters</Button>
        )}
      </div>

      {actionError && (
        <p className="mt-4 rounded-lg bg-red-50 px-4 py-2 text-sm text-danger" role="alert">{actionError}</p>
      )}

      <div className="mt-6">
        {listings.isPending ? (
          <LoadingSkeleton lines={5} />
        ) : listings.isError ? (
          <ErrorState error={listings.error} onRetry={() => listings.refetch()} title="Could not load roommate listings" />
        ) : visible.length === 0 ? (
          <EmptyState
            title={showMineOnly ? 'You have no listings yet' : 'No roommate listings found'}
            description={
              showMineOnly
                ? 'Post a listing to find a flatmate near your college.'
                : 'No listings match these filters yet. Try a higher budget or a different college.'
            }
            icon={<Home className="h-6 w-6" aria-hidden />}
            action={
              user ? (
                <Button size="sm" onClick={() => openForm(null)}>Post a listing</Button>
              ) : (
                <Link to="/login"><Button size="sm">Log in to post a listing</Button></Link>
              )
            }
          />
        ) : (
          <>
            <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
              {visible.map((l) => {
                const isOwn = !!user && user.id === l.user_id
                const busy = busyId === l.id
                return (
                  <article
                    key={l.id}
                    className="flex min-w-0 flex-col gap-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5 transition-all hover:border-slate-300 hover:shadow-md"
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge tone={l.status === 'open' ? 'green' : 'default'}>
                        {l.status === 'open' ? 'Open' : 'Closed'}
                      </Badge>
                      <span className="ml-auto flex min-w-0 items-center gap-1 break-words text-right text-sm font-semibold text-slate-900">
                        <IndianRupee className="h-4 w-4 shrink-0" aria-hidden />
                        {formatBudgetRange(l)}
                      </span>
                    </div>
                    <h2 className="text-lg font-semibold tracking-tight text-slate-900">
                      <button type="button" className="min-h-10 w-full break-words py-1 text-left hover:underline sm:min-h-0 sm:py-0" onClick={() => setDetail(l)}>
                        {l.title}
                      </button>
                    </h2>
                    {l.description && <p className="line-clamp-2 text-sm text-slate-600">{l.description}</p>}
                    <div className="mt-auto space-y-1 text-sm text-slate-600">
                      {l.college_name && <p className="break-words font-medium text-slate-900">{l.college_name}</p>}
                      {l.location && (
                        <p className="flex items-start gap-1">
                          <MapPin className="mt-0.5 h-4 w-4 shrink-0" aria-hidden /> <span className="min-w-0 break-words">{l.location}</span>
                        </p>
                      )}
                      <p className="flex min-w-0 items-center gap-2 break-words">
                        <ProfileAvatar profile={l.lister} size="xs" />
                        {l.lister ? profileDisplayName(l.lister) : 'Listing owner'}
                      </p>
                    </div>
                    <div className="flex flex-wrap gap-2 pt-1">
                      <Button size="sm" variant="outline" className="min-h-10 flex-1 px-2 sm:min-h-8 sm:flex-none sm:px-3" onClick={() => setDetail(l)}>View details</Button>
                      {isOwn && (
                        <>
                          <Button size="sm" variant="ghost" className="min-h-10 flex-1 px-2 sm:min-h-8 sm:flex-none sm:px-3" disabled={busy} onClick={() => openForm(l)}>Edit</Button>
                          {l.status === 'open' && (
                            <Button size="sm" variant="ghost" className="min-h-10 flex-1 px-2 sm:min-h-8 sm:flex-none sm:px-3" disabled={busy} onClick={() => runAction('close', l)}>
                              {busy ? 'Working…' : 'Close'}
                            </Button>
                          )}
                          <Button size="sm" variant="ghost" className="min-h-10 flex-1 px-2 sm:min-h-8 sm:flex-none sm:px-3" disabled={busy} onClick={() => runAction('delete', l)} aria-label={`Delete listing ${l.title}`}>
                            Delete
                          </Button>
                        </>
                      )}
                    </div>
                  </article>
                )
              })}
            </div>
            <Pagination page={page} totalPages={listings.data.totalPages} onPage={setPage} />
          </>
        )}
      </div>

      <Dialog
        open={formOpen}
        onClose={() => setFormOpen(false)}
        title={editing ? 'Edit your listing' : 'Post a roommate listing'}
      >
        <ListingForm
          initial={editing}
          onDone={() => {
            setFormOpen(false)
            setEditing(null)
            void refresh()
          }}
          onCancel={() => {
            setFormOpen(false)
            setEditing(null)
          }}
        />
      </Dialog>

      <Dialog open={detail !== null} onClose={() => setDetail(null)} title={detail?.title ?? 'Listing'}>
        {detail && <ListingDetail listing={detail} onClose={() => setDetail(null)} />}
      </Dialog>

      <p className="mt-6 flex items-start gap-2 text-xs text-slate-600">
        <User className="mt-0.5 h-4 w-4 shrink-0 text-royal" aria-hidden />
        Safety: meet in a public place first, never pay in advance, and verify the room and the
        person before signing anything. College360 does not verify listings or handle payments.
      </p>
    </div>
  )
}
