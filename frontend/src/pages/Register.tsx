import { Controller, useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import { Link, useNavigate } from 'react-router-dom'
import { useState } from 'react'
import { MailCheck, UserPlus } from 'lucide-react'
import { useAuth } from '../context/AuthContext'
import { supabase } from '../lib/supabase'
import { Button } from '../components/ui/button'
import { Input, Select } from '../components/ui/input'
import { getChosenMemberType } from '../lib/memberTypeChoice'

const schema = z.object({
  fullName: z.string().min(2, 'Please enter your full name.'),
  email: z.string().email('Enter a valid email address.'),
  password: z.string().min(8, 'Password must be at least 8 characters.'),
  role: z.enum(['student', 'current_student', 'alumni', 'parent']),
})

type FormValues = z.infer<typeof schema>

/**
 * After sign-up, Supabase either signs the user straight in (email
 * confirmation off) or leaves them without a session until they click
 * the confirmation link (email confirmation on). This page reports
 * whichever actually happened: a signed-in redirect, or a "check your
 * email" state with a working resend action — never a guess.
 */
export function RegisterPage() {
  const { signUp, configured } = useAuth()
  const navigate = useNavigate()
  const [error, setError] = useState<string | null>(null)
  const [done, setDone] = useState<'session' | 'verify' | null>(null)
  const [registeredEmail, setRegisteredEmail] = useState('')
  const [resendMsg, setResendMsg] = useState<string | null>(null)
  const [resendError, setResendError] = useState<string | null>(null)
  const [resending, setResending] = useState(false)
  const {
    register,
    handleSubmit,
    control,
    formState: { errors, isSubmitting },
  } = useForm<FormValues>({
    resolver: zodResolver(schema),
    // First-visit chooser choice pre-fills the type here.
    defaultValues: {
      role:
        getChosenMemberType() === 'current_student'
          ? 'current_student'
          : getChosenMemberType() === 'passed_out'
            ? 'alumni'
            : 'student',
    },
  })

  const onSubmit = async (values: FormValues) => {
    setError(null)
    const { error: err } = await signUp(values.email.trim(), values.password, values.fullName.trim(), values.role)
    if (err) {
      setError(err)
      return
    }
    setRegisteredEmail(values.email.trim())
    // Did Supabase sign us in straight away? Only then is the account
    // usable without a confirmation click.
    const { data } = (await supabase?.auth.getSession()) ?? { data: { session: null } }
    if (data.session) {
      setDone('session')
      // Member-type-first onboarding: complete the profile next, with
      // the type chosen here preselected.
      const type = values.role === 'current_student' ? 'current_student'
        : values.role === 'alumni' ? 'passed_out'
        : values.role === 'student' ? 'aspiring_student' : null
      setTimeout(() => navigate(type ? `/profile/edit?type=${type}` : '/dashboard'), 2500)
    } else {
      setDone('verify')
    }
  }

  const resend = async () => {
    setResendMsg(null)
    setResendError(null)
    if (!supabase) {
      setResendError('Email verification is not configured yet.')
      return
    }
    setResending(true)
    const { error } = await supabase.auth.resend({
      type: 'signup',
      email: registeredEmail,
      options: { emailRedirectTo: `${window.location.origin}/verify-email` },
    })
    setResending(false)
    if (error) setResendError(error.message)
    else setResendMsg(`A new verification email was sent to ${registeredEmail}. Check your inbox (and spam folder).`)
  }

  return (
    <div className="container-x flex max-w-md flex-col py-8 sm:py-12">
      <h1 className="text-2xl font-bold tracking-tight text-slate-900">Create your account</h1>
      <p className="mt-2 text-slate-600">Save colleges and comparisons, free forever.</p>

      {!configured && (
        <div className="mt-6 break-words rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-800">
          <strong>Registration is not configured yet.</strong> Supabase credentials
          (VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY) are missing, so accounts
          cannot be created right now.
        </div>
      )}

      {done === 'session' ? (
        <div className="mt-6 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-6" role="status">
          <h2 className="text-lg font-semibold tracking-tight text-slate-900">Account created</h2>
          <p className="mt-2 text-sm text-slate-600">
            Your account was created and you are signed in. Next, complete your profile…
          </p>
          <Link to="/profile/edit" className="mt-4 inline-flex min-h-10 items-center font-semibold text-royal hover:underline sm:min-h-0">
            Complete my profile →
          </Link>
        </div>
      ) : done === 'verify' ? (
        <div className="mt-6 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-6" role="status">
          <MailCheck className="h-8 w-8 text-royal" aria-hidden />
          <h2 className="mt-3 text-lg font-semibold tracking-tight text-slate-900">Check your email to verify</h2>
          <p className="mt-2 text-sm text-slate-600">
            Your account was created. We sent a verification link to{' '}
            <span className="break-all font-semibold text-slate-900">{registeredEmail}</span> — click it to
            activate your account, then log in and complete your profile. The link expires after an hour.
          </p>
          <p className="mt-2 text-sm text-slate-600">
            No email yet? Check your spam folder, or send a new one:
          </p>
          {resendMsg && (
            <p className="mt-3 text-sm font-medium text-green-700" role="status">{resendMsg}</p>
          )}
          {resendError && (
            <p className="mt-3 text-sm text-danger" role="alert">{resendError}</p>
          )}
          <div className="mt-4 flex flex-wrap gap-2">
            <Button className="w-full sm:w-auto" onClick={resend} disabled={resending} variant="outline">
              {resending ? 'Sending…' : 'Resend verification email'}
            </Button>
            <Link to="/login" className="w-full sm:w-auto">
              <Button className="w-full sm:w-auto">Go to log in</Button>
            </Link>
          </div>
        </div>
      ) : (
        <form onSubmit={handleSubmit(onSubmit)} className="mt-6 space-y-4 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-6" noValidate>
          <div>
            <label htmlFor="reg-name" className="label">Full name</label>
            <Input id="reg-name" autoComplete="name" placeholder="Your full name" {...register('fullName')} />
            {errors.fullName && <p className="mt-1 text-sm text-danger">{errors.fullName.message}</p>}
          </div>
          <div>
            <label htmlFor="reg-email" className="label">Email</label>
            <Input id="reg-email" type="email" autoComplete="email" placeholder="you@example.com" {...register('email')} />
            {errors.email && <p className="mt-1 text-sm text-danger">{errors.email.message}</p>}
          </div>
          <div>
            <label htmlFor="reg-password" className="label">Password</label>
            <Input id="reg-password" type="password" autoComplete="new-password" placeholder="At least 8 characters" {...register('password')} />
            {errors.password && <p className="mt-1 text-sm text-danger">{errors.password.message}</p>}
          </div>
          <div>
            <label htmlFor="reg-role" className="label">I am a…</label>
            <Controller
              name="role"
              control={control}
              render={({ field }) => (
                <Select
                  id="reg-role"
                  value={field.value}
                  onChange={(e) => field.onChange(e.target.value)}
                  onBlur={field.onBlur}
                >
                  <option value="student">Aspiring student (preparing for admission / exams)</option>
                  <option value="current_student">Current student (enrolled in a college)</option>
                  <option value="alumni">Passed out (graduated from a college)</option>
                  <option value="parent">Parent</option>
                </Select>
              )}
            />
            {errors.role && <p className="mt-1 text-sm text-danger">{errors.role.message}</p>}
          </div>
          {error && (
            <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-danger" role="alert">{error}</p>
          )}
          <Button type="submit" size="lg" className="w-full" disabled={!configured || isSubmitting}>
            <UserPlus className="h-4 w-4" aria-hidden /> {isSubmitting ? 'Creating account…' : 'Create account'}
          </Button>
        </form>
      )}
      <p className="mt-4 text-center text-sm text-slate-600">
        Already have an account?{' '}
        <Link to="/login" className="font-semibold text-royal hover:underline">Log in</Link>
      </p>
    </div>
  )
}
