// /forgot-password — request a password reset email (audit/redesign programme).
// Uses supabase.auth.resetPasswordForEmail with a redirect back to
// /reset-password. The page never claims the email was sent when
// Supabase reports an error, and it never reveals whether the address
// has an account — Supabase sends the mail only when one exists.
import { useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { KeyRound, MailCheck } from 'lucide-react'
import { supabase } from '../lib/supabase'
import { Button } from '../components/ui/button'
import { Input } from '../components/ui/input'

export function ForgotPasswordPage() {
  const [email, setEmail] = useState('')
  const [sent, setSent] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault()
    setError(null)
    if (!supabase) {
      setError('Password reset is not configured yet — Supabase credentials are missing.')
      return
    }
    setBusy(true)
    const { error: err } = await supabase.auth.resetPasswordForEmail(email.trim(), {
      redirectTo: `${window.location.origin}/reset-password`,
    })
    setBusy(false)
    if (err) {
      setError(err.message)
      return
    }
    setSent(true)
  }

  return (
    <div className="container-x flex max-w-md flex-col py-8 sm:py-12">
      <h1 className="text-2xl font-bold tracking-tight text-slate-900">Forgot your password?</h1>
      <p className="mt-2 text-slate-600">
        Enter the email you signed up with and we will send you a link to set a new password.
      </p>

      {sent ? (
        <div className="mt-6 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-6" role="status">
          <MailCheck className="h-8 w-8 text-green-600" aria-hidden />
          <h2 className="mt-3 text-lg font-semibold tracking-tight text-slate-900">Check your inbox</h2>
          <p className="mt-2 text-sm text-slate-600">
            If an account exists for <span className="break-all font-semibold text-slate-900">{email.trim()}</span>, a
            password-reset link is on its way. The link expires after an hour — check your spam folder
            if you do not see it.
          </p>
          <p className="mt-4 text-sm text-slate-600">
            <Link to="/login" className="inline-flex min-h-10 items-center font-semibold text-royal hover:underline sm:min-h-0">Back to log in</Link>
          </p>
        </div>
      ) : (
        <form onSubmit={onSubmit} className="mt-6 space-y-4 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-6">
          <div>
            <label htmlFor="fp-email" className="label">Email</label>
            <Input
              id="fp-email"
              type="email"
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              required
              placeholder="you@example.com"
            />
          </div>
          {error && (
            <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-danger" role="alert">{error}</p>
          )}
          {!supabase && (
            <p className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800" role="status">
              Password reset is not configured yet — Supabase credentials are missing. The site
              administrator needs to set the Supabase URL and anon key first.
            </p>
          )}
          <Button type="submit" size="lg" className="w-full" disabled={!supabase || busy}>
            <KeyRound className="h-4 w-4" aria-hidden /> {busy ? 'Sending…' : 'Send reset link'}
          </Button>
        </form>
      )}
      <p className="mt-4 text-center text-sm text-slate-600">
        Remembered it?{' '}
        <Link to="/login" className="font-semibold text-royal hover:underline">Log in</Link>
      </p>
    </div>
  )
}
