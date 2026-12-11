import { Controller, useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import { Link, useNavigate } from 'react-router-dom'
import { useState } from 'react'
import { UserPlus } from 'lucide-react'
import { useAuth } from '../context/AuthContext'
import { USER_ROLES } from '../lib/types'
import { Button } from '../components/ui/button'
import { Input, Select } from '../components/ui/input'

const schema = z.object({
  fullName: z.string().min(2, 'Please enter your full name.'),
  email: z.string().email('Enter a valid email address.'),
  password: z.string().min(8, 'Password must be at least 8 characters.'),
  role: z.enum(['student', 'current_student', 'alumni', 'parent']),
})

type FormValues = z.infer<typeof schema>

export function RegisterPage() {
  const { signUp, configured } = useAuth()
  const navigate = useNavigate()
  const [error, setError] = useState<string | null>(null)
  const [done, setDone] = useState(false)
  const {
    register,
    handleSubmit,
    control,
    formState: { errors, isSubmitting },
  } = useForm<FormValues>({
    resolver: zodResolver(schema),
    defaultValues: { role: 'student' },
  })

  const onSubmit = async (values: FormValues) => {
    setError(null)
    const { error: err } = await signUp(values.email.trim(), values.password, values.fullName.trim(), values.role)
    if (err) {
      setError(err)
      return
    }
    setDone(true)
    setTimeout(() => navigate('/dashboard'), 2500)
  }

  return (
    <div className="container-x flex max-w-md flex-col py-12">
      <h1 className="text-3xl font-extrabold text-ink">Create your account</h1>
      <p className="mt-2 text-muted">Save colleges and comparisons, free forever.</p>

      {!configured && (
        <div className="mt-6 rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-800">
          <strong>Registration is not configured yet.</strong> Supabase credentials
          (VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY) are missing, so accounts
          cannot be created right now.
        </div>
      )}

      {done ? (
        <div className="card mt-6 p-6" role="status">
          <h2 className="font-bold text-ink">Account created</h2>
          <p className="mt-2 text-sm text-muted">
            Your account was created. If email confirmation is enabled, check your
            inbox to confirm, then log in. Redirecting to your Dashboard…
          </p>
          <Link to="/dashboard" className="mt-4 inline-block font-semibold text-royal hover:underline">
            Go to Dashboard →
          </Link>
        </div>
      ) : (
        <form onSubmit={handleSubmit(onSubmit)} className="card mt-6 space-y-4 p-6" noValidate>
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
                  {USER_ROLES.map((r) => (
                    <option key={r.value} value={r.value}>{r.label}</option>
                  ))}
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
      <p className="mt-4 text-center text-sm text-muted">
        Already have an account?{' '}
        <Link to="/login" className="font-semibold text-royal hover:underline">Log in</Link>
      </p>
    </div>
  )
}
