import { useState, type FormEvent } from 'react'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import { LogIn } from 'lucide-react'
import { useAuth } from '../context/AuthContext'
import { supabase } from '../lib/supabase'
import { Button } from '../components/ui/button'
import { Input } from '../components/ui/input'

export function LoginPage() {
  const { signIn, configured } = useAuth()
  const navigate = useNavigate()
  const location = useLocation()
  const from = (location.state as { from?: string } | null)?.from ?? '/dashboard'
  const notice = (location.state as { notice?: string } | null)?.notice ?? null
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [resendMsg, setResendMsg] = useState<string | null>(null)
  const [resendError, setResendError] = useState<string | null>(null)
  const [resending, setResending] = useState(false)

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault()
    setError(null)
    setResendMsg(null)
    setResendError(null)
    setBusy(true)
    const { error: err } = await signIn(email.trim(), password)
    setBusy(false)
    if (err) setError(err)
    else navigate(from, { replace: true })
  }

  // Supabase refuses sign-in until the email is confirmed. Offer a
  // real resend instead of leaving the user stuck on the error.
  const emailNotConfirmed = !!error && /not confirmed|email not confirmed|confirm your email/i.test(error)

  const resendVerification = async () => {
    setResendMsg(null)
    setResendError(null)
    if (!supabase) {
      setResendError('Email verification is not configured yet.')
      return
    }
    setResending(true)
    const { error } = await supabase.auth.resend({
      type: 'signup',
      email: email.trim(),
      options: { emailRedirectTo: `${window.location.origin}/verify-email` },
    })
    setResending(false)
    if (error) setResendError(error.message)
    else setResendMsg(`A new verification email was sent to ${email.trim()}. Check your inbox (and spam folder).`)
  }

  return (
    <div className="container-x flex max-w-md flex-col py-8 sm:py-12">
      <h1 className="text-2xl font-bold tracking-tight text-slate-900">Log in</h1>
      <p className="mt-2 text-slate-600">Welcome back to College360.</p>

      {notice && (
        <div className="mt-6 break-words rounded-xl border border-sky-200 bg-sky-50 p-4 text-sm text-sky-900" role="status">
          {notice}
        </div>
      )}

      {!configured && (
        <div className="mt-6 break-words rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-800">
          <strong>Sign-in is not configured yet.</strong> Supabase credentials
          (VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY) are missing, so accounts
          cannot be created or signed into right now.
        </div>
      )}

      <form onSubmit={onSubmit} className="mt-6 space-y-4 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-6">
        <div>
          <label htmlFor="login-email" className="label">Email</label>
          <Input id="login-email" type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} required placeholder="you@example.com" />
        </div>
        <div>
          <label htmlFor="login-password" className="label">Password</label>
          <Input id="login-password" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required placeholder="Your password" />
          <p className="mt-2 text-right text-sm">
            <Link to="/forgot-password" className="inline-flex min-h-10 items-center font-semibold text-royal hover:underline sm:min-h-0">Forgot password?</Link>
          </p>
        </div>
        {error && (
          <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-danger" role="alert">{error}</p>
        )}
        {emailNotConfirmed && (
          <div className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800">
            <p>Your email is not verified yet — check your inbox for the verification link.</p>
            {resendMsg && (
              <p className="mt-1 font-medium text-green-700" role="status">{resendMsg}</p>
            )}
            {resendError && (
              <p className="mt-1 text-danger" role="alert">{resendError}</p>
            )}
            <Button type="button" variant="outline" size="sm" className="mt-2 min-h-10 w-full sm:min-h-8 sm:w-auto" disabled={resending || !email.trim()} onClick={resendVerification}>
              {resending ? 'Sending…' : 'Resend verification email'}
            </Button>
          </div>
        )}
        <Button type="submit" size="lg" className="w-full" disabled={!configured || busy}>
          <LogIn className="h-4 w-4" aria-hidden /> {busy ? 'Logging in…' : 'Log in'}
        </Button>
      </form>
      <p className="mt-4 text-center text-sm text-slate-600">
        No account yet?{' '}
        <Link to="/register" className="font-semibold text-royal hover:underline">Create one</Link>
      </p>
    </div>
  )
}
