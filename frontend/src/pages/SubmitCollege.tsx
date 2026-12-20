// /submit-college — a college owner/representative submits a new college
// for admin review. Mandatory approval: the listing is NOT public until a
// super admin approves it in the review queue; until then it stays
// "Pending review" and out of Explore/search.
import { useState } from 'react'
import { Link } from 'react-router-dom'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Controller, useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import { Building2, CheckCircle2, Loader2, ShieldCheck } from 'lucide-react'
import { ApiClientError } from '../lib/api'
import {
  approvalApi,
  type CollegeSubmissionInput,
  type SubmissionDocument,
} from '../lib/apiApproval'
import { INDIAN_STATES } from '../lib/types'
import { useAuth } from '../context/AuthContext'
import { DocumentUploader } from '../components/ApprovalWidgets'
import { Button } from '../components/ui/button'
import { Input, Select, Textarea } from '../components/ui/input'
import { Card, CardContent, CardHeader } from '../components/ui/card'

const optionalUrl = z
  .string()
  .trim()
  .max(500)
  .refine((v) => v === '' || /^https?:\/\/\S+$/.test(v) || /^www\.\S+$/.test(v), {
    message: 'Enter a valid website URL (starting with https://).',
  })
  .optional()

const schema = z.object({
  name: z.string().trim().min(3, 'Enter the full college name.').max(300),
  city: z.string().trim().min(2, 'Enter the city.').max(120),
  state: z.string().trim().min(1, 'Select the state.'),
  district: z.string().trim().max(120).optional(),
  type: z.string().optional(),
  affiliation: z.string().trim().max(300).optional(),
  website: optionalUrl,
  email: z
    .string()
    .trim()
    .max(200)
    .refine((v) => v === '' || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v), {
      message: 'Enter a valid email address.',
    })
    .optional(),
  phone: z.string().trim().max(30).optional(),
  established_year: z
    .string()
    .trim()
    .refine(
      (v) => v === '' || (/^\d{4}$/.test(v) && Number(v) >= 1800 && Number(v) <= new Date().getFullYear()),
      { message: 'Enter a valid established year.' },
    )
    .optional(),
  description: z.string().trim().max(2000).optional(),
  message: z.string().trim().max(2000).optional(),
})

type FormValues = z.infer<typeof schema>

function FieldError({ message }: { message?: string }) {
  return message ? <p className="mt-1 text-sm text-danger">{message}</p> : null
}

export function SubmitCollegePage() {
  const { getToken } = useAuth()
  const queryClient = useQueryClient()
  const [documents, setDocuments] = useState<SubmissionDocument[]>([])
  const [unresolvedUploads, setUnresolvedUploads] = useState(0)
  const [submittedName, setSubmittedName] = useState<string | null>(null)

  const form = useForm<FormValues>({
    resolver: zodResolver(schema),
    defaultValues: {
      name: '', city: '', state: '', district: '', type: '', affiliation: '',
      website: '', email: '', phone: '', established_year: '', description: '', message: '',
    },
  })
  const errors = form.formState.errors

  const submit = useMutation({
    mutationFn: async (values: FormValues) => {
      const token = await getToken()
      if (!token) throw new ApiClientError('Log in to submit your college.', 401)
      const clean = (v?: string) => (v && v.trim() ? v.trim() : undefined)
      const input: CollegeSubmissionInput = {
        name: values.name.trim(),
        city: values.city.trim(),
        state: values.state,
        district: clean(values.district),
        type: clean(values.type),
        affiliation: clean(values.affiliation),
        website: clean(values.website),
        email: clean(values.email),
        phone: clean(values.phone),
        established_year: values.established_year?.trim()
          ? Number(values.established_year)
          : undefined,
        description: clean(values.description),
        message: clean(values.message),
        documents: documents.length > 0 ? documents : undefined,
      }
      return approvalApi.createSubmission(token, input)
    },
    onSuccess: async (res) => {
      setSubmittedName(res.college?.name ?? form.getValues('name'))
      await queryClient.invalidateQueries({ queryKey: ['my-submissions'] })
      window.scrollTo({ top: 0, behavior: 'smooth' })
    },
  })

  if (submittedName) {
    return (
      <div className="container-x py-8">
        <Card className="mx-auto max-w-2xl">
          <CardContent className="py-8 text-center">
            <span className="mx-auto flex h-14 w-14 items-center justify-center rounded-full bg-green-100 text-green-700">
              <CheckCircle2 className="h-7 w-7" aria-hidden />
            </span>
            <h1 className="mt-4 break-words text-2xl font-bold tracking-tight text-slate-900">
              “{submittedName}” submitted for review
            </h1>
            <p className="mx-auto mt-2 max-w-md text-sm leading-relaxed text-slate-600">
              Your college is now <strong>Pending review</strong>. It will appear publicly on
              College360 only after a super admin verifies the details and approves the listing.
              If the admin needs more information, you will see the request under My submissions.
            </p>
            <div className="mt-6 flex flex-wrap justify-center gap-2 [&>*]:flex-1 sm:[&>*]:flex-none">
              <Link to="/my-submissions" className="btn-primary">View my submissions</Link>
              <Link to="/explore" className="btn-secondary">Browse approved colleges</Link>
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
        <h1 className="mt-1 text-2xl font-bold tracking-tight text-slate-900">Submit your college</h1>
        <p className="mt-1 text-slate-600">
          Add your institution to College360. Already listed?{' '}
          <Link to="/claim-college" className="font-medium text-royal hover:underline">
            Claim your existing college profile
          </Link>{' '}
          instead of creating a duplicate.
        </p>

        <div className="mt-4 flex gap-3 rounded-xl border border-blue-200 bg-blue-50 px-4 py-3 text-sm text-blue-900">
          <ShieldCheck className="mt-0.5 h-5 w-5 shrink-0" aria-hidden />
          <p>
            <strong>Admin approval is mandatory.</strong> Your listing stays private as “Pending
            review” until a super admin verifies the college details and documents and approves
            it. Only approved colleges appear in Explore, search and public listings.
          </p>
        </div>

        <Card className="mt-6">
          <CardHeader
            title="College details"
            subtitle="Name, city and state are required. Everything else helps the admin verify your college."
          />
          <CardContent>
            <form
              noValidate
              onSubmit={form.handleSubmit((v) => submit.mutate(v))}
              className="grid gap-4 sm:grid-cols-2"
            >
              <div className="sm:col-span-2">
                <label htmlFor="sc-name" className="label">College name *</label>
                <Input id="sc-name" {...form.register('name')} placeholder="e.g. KL University" />
                <FieldError message={errors.name?.message} />
              </div>
              <div>
                <label htmlFor="sc-city" className="label">City *</label>
                <Input id="sc-city" {...form.register('city')} placeholder="e.g. Vijayawada" />
                <FieldError message={errors.city?.message} />
              </div>
              <div>
                <label htmlFor="sc-state" className="label">State *</label>
                <Controller
                  name="state"
                  control={form.control}
                  render={({ field }) => (
                    <Select
                      id="sc-state"
                      value={field.value}
                      onChange={(e) => field.onChange(e.target.value)}
                      onBlur={field.onBlur}
                    >
                      <option value="">Select state…</option>
                      {INDIAN_STATES.map((s) => (
                        <option key={s} value={s}>{s}</option>
                      ))}
                    </Select>
                  )}
                />
                <FieldError message={errors.state?.message} />
              </div>
              <div>
                <label htmlFor="sc-district" className="label">District</label>
                <Input id="sc-district" {...form.register('district')} />
                <FieldError message={errors.district?.message} />
              </div>
              <div>
                <label htmlFor="sc-type" className="label">Type</label>
                <Controller
                  name="type"
                  control={form.control}
                  render={({ field }) => (
                    <Select
                      id="sc-type"
                      value={field.value ?? ''}
                      onChange={(e) => field.onChange(e.target.value)}
                      onBlur={field.onBlur}
                    >
                      <option value="">Select…</option>
                      <option value="government">Government</option>
                      <option value="private">Private</option>
                      <option value="deemed">Deemed university</option>
                      <option value="autonomous">Autonomous</option>
                    </Select>
                  )}
                />
              </div>
              <div className="sm:col-span-2">
                <label htmlFor="sc-affiliation" className="label">Affiliation / university</label>
                <Input
                  id="sc-affiliation"
                  {...form.register('affiliation')}
                  placeholder="e.g. Affiliated to JNTUK, Kakinada"
                />
                <FieldError message={errors.affiliation?.message} />
              </div>
              <div>
                <label htmlFor="sc-website" className="label">Official website</label>
                <Input id="sc-website" {...form.register('website')} placeholder="https://…" inputMode="url" />
                <FieldError message={errors.website?.message} />
              </div>
              <div>
                <label htmlFor="sc-established" className="label">Established year</label>
                <Input
                  id="sc-established"
                  {...form.register('established_year')}
                  placeholder="e.g. 1980"
                  inputMode="numeric"
                />
                <FieldError message={errors.established_year?.message} />
              </div>
              <div>
                <label htmlFor="sc-email" className="label">Official email</label>
                <Input id="sc-email" {...form.register('email')} placeholder="info@college.edu.in" inputMode="email" />
                <FieldError message={errors.email?.message} />
              </div>
              <div>
                <label htmlFor="sc-phone" className="label">Phone</label>
                <Input id="sc-phone" {...form.register('phone')} placeholder="+91 …" inputMode="tel" />
                <FieldError message={errors.phone?.message} />
              </div>
              <div className="sm:col-span-2">
                <label htmlFor="sc-description" className="label">About the college</label>
                <Textarea
                  id="sc-description"
                  rows={4}
                  {...form.register('description')}
                  placeholder="A short, factual description of the institution, courses offered and campus."
                />
                <FieldError message={errors.description?.message} />
              </div>
              <div className="sm:col-span-2">
                <label htmlFor="sc-message" className="label">Message to the admin</label>
                <Textarea
                  id="sc-message"
                  rows={3}
                  {...form.register('message')}
                  placeholder="Your role at the college and anything that helps verification (not shown publicly)."
                />
                <FieldError message={errors.message?.message} />
              </div>
              <div className="sm:col-span-2">
                <DocumentUploader
                  value={documents}
                  onChange={setDocuments}
                  getToken={getToken}
                  onUnresolvedChange={setUnresolvedUploads}
                />
              </div>

              {unresolvedUploads > 0 && (
                <p className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900 sm:col-span-2" role="status">
                  A document is still uploading or failed to upload. Retry or remove it above before
                  submitting, so nothing is silently left out. Documents are optional — you can
                  remove a failed file and submit without it.
                </p>
              )}
              {submit.isError && (
                <p className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-900 sm:col-span-2" role="alert">
                  {submit.error instanceof Error
                    ? submit.error.message
                    : 'Your submission could not be sent. Please try again.'}
                </p>
              )}

              <div className="flex flex-col items-stretch gap-3 sm:col-span-2 sm:flex-row sm:flex-wrap sm:items-center">
                <Button type="submit" className="w-full sm:w-auto" disabled={submit.isPending || unresolvedUploads > 0}>
                  {submit.isPending ? (
                    <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
                  ) : (
                    <Building2 className="h-4 w-4" aria-hidden />
                  )}
                  {submit.isPending ? 'Submitting…' : 'Submit for admin review'}
                </Button>
                <Link to="/my-submissions" className="inline-flex min-h-10 items-center justify-center text-sm font-medium text-royal hover:underline sm:min-h-0 sm:justify-start">
                  View my submissions
                </Link>
              </div>
            </form>
          </CardContent>
        </Card>
      </div>
    </div>
  )
}
