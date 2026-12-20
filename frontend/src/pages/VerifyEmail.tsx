// /verify-email — email verification landing page (audit/redesign programme).
// Supabase sends the confirmation link here after sign-up. Supabase JS
// picks the code up from the URL automatically (detectSessionInUrl) and
// creates a session; this page reports the real outcome — verified,
// already verified, expired/invalid link, or an error from Supabase —
// and offers a resend when the link failed.
import { useEffect, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { CheckCircle2, MailCheck, XCircle } from 'lucide-react'
import { supabase } from '../lib/supabase'
import { useAuth } from '../context/AuthContext'
import { Button } from '../components/ui/button'
import { Input } from '../components/ui/input'

type VerifyState = 'checking' | 'verified' | 'failed'

export function VerifyEmailPage() {
  const { user } = useAuth()
  const [searchParams] = useSearchParams()
  const [state, setState] = useState<VerifyState>('checking')
  const [message, setMessage] = useState<string | null>(null)
  const [resendEmail, setResendEmail] = useState('')
  const [resendMsg, setResendMsg] = useState<string | null>(null)
  const [resendError, setResendError] = useState<string | null>(null)
  const [resending, setResending] = useState(false)

  useEffect(() => {
    if (!supabase) {
      setState('failed')
      setMessage('Email verification is not configured yet — Supabase credentials are missing.')
      return
    }
    // Supabase reports a failed confirmation in the URL itself.
    const urlError = searchParams.get('error_description') ?? searchParams.get('error')
    if (urlError) {
      setState('failed')
      setMessage(urlError)
      return
    }
    // The SDK exchanges the code in the URL for a session on load.
    // Give it a moment, then check whether a session exists.
    const client = supabase
    const t = setTimeout(() => {
      client.auth.getSession().then(({ data }) => {
        if (data.session?.user?.email_confirmed_at) {
          setState('verified')
        } else if (data.session) {
          setState('verified')
        } else {
          setState('failed')
          setMessage('This verification link is expired or has already been used. Request a new one below.')
        }
      })
    }, 1200)
    return () => clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const resend = async () => {
    setResendMsg(null)
    setResendError(null)
    const email = resendEmail.trim()
    if (!email) {
      setResendError('Enter the email address you signed up with.')
      return
    }
    if (!supabase) {
      setResendError('Email verification is not configured yet.')
      return
    }
    setResending(true)
    const { error } = await supabase.auth.resend({
      type: 'signup',
      email,
      options: { emailRedirectTo: `${window.location.origin}/verify-email` },
    })
    setResending(false)
    if (error) setResendError(error.message)
    else setResendMsg(`A new verification email was sent to ${email}. Check your inbox (and spam folder).`)
  }

  return (
    <div className="container-x flex max-w-md flex-col py-8 sm:py-12">
      <h1 className="text-2xl font-bold tracking-tight text-slate-900">Verify your email</h1>

      {state === 'checking' && (
        <p className="mt-6 text-sm text-slate-600" aria-busy="true">
          Checking your verification link…
        </p>
      )}

      {state === 'verified' && (
        <div className="mt-6 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-6" role="status">
          <CheckCircle2 className="h-8 w-8 text-green-600" aria-hidden />
          <h2 className="mt-3 text-lg font-semibold tracking-tight text-slate-900">Your email is verified</h2>
          <p className="mt-2 text-sm text-slate-600">
            {user?.email ? (
              <>
                <span className="break-all font-semibold text-slate-900">{user.email}</span> is confirmed. You are
                signed in and ready to use College360.
              </>
            ) : (
              'Your email is confirmed. You can now log in and use College360.'
            )}
          </p>
          <Link to="/dashboard" className="mt-4 block sm:inline-block">
            <Button className="w-full sm:w-auto">Go to Dashboard</Button>
          </Link>
        </div>
      )}

      {state === 'failed' && (
        <div className="mt-6 space-y-4">
          <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-6">
            <XCircle className="h-8 w-8 text-danger" aria-hidden />
            <h2 className="mt-3 text-lg font-semibold tracking-tight text-slate-900">Verification did not work</h2>
            <p className="mt-2 text-sm text-slate-600">
              {message ?? 'This verification link is expired or has already been used.'}
            </p>
          </div>
          <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-6">
            <h2 className="flex items-start gap-2 text-lg font-semibold tracking-tight text-slate-900">
              <MailCheck className="mt-0.5 h-5 w-5 shrink-0 text-royal" aria-hidden /> Send a new verification email
            </h2>
            <div className="mt-3 space-y-3">
              <div>
                <label htmlFor="ve-email" className="label">Email you signed up with</label>
                <Input
                  id="ve-email"
                  type="email"
                  autoComplete="email"
                  value={resendEmail}
                  onChange={(e) => setResendEmail(e.target.value)}
                  placeholder="you@example.com"
                />
              </div>
              {resendMsg && (
                <p className="text-sm font-medium text-green-700" role="status">{resendMsg}</p>
              )}
              {resendError && (
                <p className="text-sm text-danger" role="alert">{resendError}</p>
              )}
              <Button className="w-full sm:w-auto" onClick={resend} disabled={resending}>
                {resending ? 'Sending…' : 'Resend verification email'}
              </Button>
            </div>
          </div>
          <p className="text-center text-sm text-slate-600">
            <Link to="/login" className="inline-flex min-h-10 items-center font-semibold text-royal hover:underline sm:min-h-0">Back to log in</Link>
          </p>
        </div>
      )}
    </div>
  )
}
