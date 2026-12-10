import { useState, type FormEvent } from 'react'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import { LogIn } from 'lucide-react'
import { useAuth } from '../context/AuthContext'
import { Button } from '../components/ui/button'
import { Input } from '../components/ui/input'

export function LoginPage() {
  const { signIn, configured } = useAuth()
  const navigate = useNavigate()
  const location = useLocation()
  const from = (location.state as { from?: string } | null)?.from ?? '/dashboard'
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault()
    setError(null)
    setBusy(true)
    const { error: err } = await signIn(email.trim(), password)
    setBusy(false)
    if (err) setError(err)
    else navigate(from, { replace: true })
  }

  return (
    <div className="container-x flex max-w-md flex-col py-12">
      <h1 className="text-3xl font-extrabold text-ink">Log in</h1>
      <p className="mt-2 text-muted">Welcome back to College360.</p>

      {!configured && (
        <div className="mt-6 rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-800">
          <strong>Sign-in is not configured yet.</strong> Supabase credentials
          (VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY) are missing, so accounts
          cannot be created or signed into right now.
        </div>
      )}

      <form onSubmit={onSubmit} className="card mt-6 space-y-4 p-6">
        <div>
          <label htmlFor="login-email" className="label">Email</label>
          <Input id="login-email" type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} required placeholder="you@example.com" />
        </div>
        <div>
          <label htmlFor="login-password" className="label">Password</label>
          <Input id="login-password" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required placeholder="Your password" />
        </div>
        {error && (
          <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-danger" role="alert">{error}</p>
        )}
        <Button type="submit" size="lg" className="w-full" disabled={!configured || busy}>
          <LogIn className="h-4 w-4" aria-hidden /> {busy ? 'Logging in…' : 'Log in'}
        </Button>
      </form>
      <p className="mt-4 text-center text-sm text-muted">
        No account yet?{' '}
        <Link to="/register" className="font-semibold text-royal hover:underline">Create one</Link>
      </p>
    </div>
  )
}
