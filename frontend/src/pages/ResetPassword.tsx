// /reset-password — set a new password from the reset email link
// (audit/redesign programme). The reset link signs the user in with a
// recovery session; supabase.auth.updateUser then sets the new
// password. The form is Zod-validated (8+ characters, must match the
// confirmation). Without a valid recovery session the page says so
// honestly and points back to /forgot-password.
import { useEffect, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import { CheckCircle2, KeyRound } from 'lucide-react'
import { supabase } from '../lib/supabase'
import { Button } from '../components/ui/button'
import { Input } from '../components/ui/input'

const schema = z
  .object({
    password: z.string().min(8, 'Password must be at least 8 characters.'),
    confirm: z.string().min(1, 'Please repeat your new password.'),
  })
  .refine((v) => v.password === v.confirm, {
    message: 'Passwords do not match.',
    path: ['confirm'],
  })

type FormValues = z.infer<typeof schema>

export function ResetPasswordPage() {
  const navigate = useNavigate()
  const [checking, setChecking] = useState(true)
  const [hasSession, setHasSession] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [done, setDone] = useState(false)
  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<FormValues>({ resolver: zodResolver(schema) })

  // The reset link carries a recovery session — Supabase JS picks it up
  // from the URL hash automatically. Without one, this page cannot work.
  useEffect(() => {
    if (!supabase) {
      setChecking(false)
      return
    }
    supabase.auth.getSession().then(({ data }) => {
      setHasSession(!!data.session)
      setChecking(false)
    })
  }, [])

  const onSubmit = async (values: FormValues) => {
    setError(null)
    if (!supabase) return
    const { error: err } = await supabase.auth.updateUser({ password: values.password })
    if (err) {
      setError(err.message)
      return
    }
    setDone(true)
    setTimeout(() => navigate('/dashboard'), 2500)
  }

  return (
    <div className="container-x flex max-w-md flex-col py-8 sm:py-12">
      <h1 className="text-2xl font-bold tracking-tight text-slate-900">Set a new password</h1>
      <p className="mt-2 text-slate-600">Choose a new password for your College360 account.</p>

      {checking ? (
        <p className="mt-6 text-sm text-slate-600" aria-busy="true">Checking your reset link…</p>
      ) : !supabase ? (
        <div className="mt-6 break-words rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-800">
          <strong>Password reset is not configured yet.</strong> Supabase credentials
          (VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY) are missing.
        </div>
      ) : done ? (
        <div className="mt-6 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-6" role="status">
          <CheckCircle2 className="h-8 w-8 text-green-600" aria-hidden />
          <h2 className="mt-3 text-lg font-semibold tracking-tight text-slate-900">Password updated</h2>
          <p className="mt-2 text-sm text-slate-600">
            Your password has been changed. Redirecting to your dashboard…
          </p>
          <Link to="/dashboard" className="mt-4 inline-flex min-h-10 items-center font-semibold text-royal hover:underline sm:min-h-0">
            Go to Dashboard →
          </Link>
        </div>
      ) : !hasSession ? (
        <div className="mt-6 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-6">
          <h2 className="text-lg font-semibold tracking-tight text-slate-900">This reset link is not valid</h2>
          <p className="mt-2 text-sm text-slate-600">
            The link may have expired or already been used. Request a fresh reset link and open it
            from the same browser.
          </p>
          <Link to="/forgot-password" className="mt-4 block sm:inline-block">
            <Button className="w-full sm:w-auto">Request a new reset link</Button>
          </Link>
        </div>
      ) : (
        <form onSubmit={handleSubmit(onSubmit)} className="mt-6 space-y-4 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-6" noValidate>
          <div>
            <label htmlFor="rp-password" className="label">New password</label>
            <Input id="rp-password" type="password" autoComplete="new-password" placeholder="At least 8 characters" {...register('password')} />
            {errors.password && <p className="mt-1 text-sm text-danger">{errors.password.message}</p>}
          </div>
          <div>
            <label htmlFor="rp-confirm" className="label">Repeat new password</label>
            <Input id="rp-confirm" type="password" autoComplete="new-password" placeholder="Repeat your new password" {...register('confirm')} />
            {errors.confirm && <p className="mt-1 text-sm text-danger">{errors.confirm.message}</p>}
          </div>
          {error && (
            <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-danger" role="alert">{error}</p>
          )}
          <Button type="submit" size="lg" className="w-full" disabled={isSubmitting}>
            <KeyRound className="h-4 w-4" aria-hidden /> {isSubmitting ? 'Updating…' : 'Update password'}
          </Button>
        </form>
      )}
    </div>
  )
}
