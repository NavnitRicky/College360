// Auth context — wraps Supabase Auth (email/password) and exposes the
// current user, their role (stored in user_metadata), and the JWT used for
// protected API calls (saved colleges / comparisons).
import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react'
import type { Session, User } from '@supabase/supabase-js'
import { supabase, supabaseConfigured } from '../lib/supabase'
import type { UserRole } from '../lib/types'

interface AuthState {
  user: User | null
  session: Session | null
  role: UserRole | null
  loading: boolean
  configured: boolean
  signIn: (email: string, password: string) => Promise<{ error: string | null }>
  signUp: (
    email: string,
    password: string,
    fullName: string,
    role: UserRole,
  ) => Promise<{ error: string | null }>
  signOut: () => Promise<void>
  updateProfile: (attrs: {
    full_name?: string
    role?: UserRole
  }) => Promise<{ error: string | null }>
  getToken: () => Promise<string | null>
}

const AuthContext = createContext<AuthState | null>(null)

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null)
  const [session, setSession] = useState<Session | null>(null)
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    if (!supabase) {
      setLoading(false)
      return
    }
    supabase.auth.getSession().then(({ data }) => {
      setSession(data.session)
      setUser(data.session?.user ?? null)
      setLoading(false)
    })
    const { data: listener } = supabase.auth.onAuthStateChange((_event, s) => {
      setSession(s)
      setUser(s?.user ?? null)
    })
    return () => listener.subscription.unsubscribe()
  }, [])

  const value = useMemo<AuthState>(() => {
    const role = (user?.user_metadata?.role as UserRole | undefined) ?? null
    return {
      user,
      session,
      role,
      loading,
      configured: supabaseConfigured,
      async signIn(email, password) {
        if (!supabase) return { error: 'Supabase is not configured yet.' }
        const { error } = await supabase.auth.signInWithPassword({ email, password })
        return { error: error?.message ?? null }
      },
      async signUp(email, password, fullName, role) {
        if (!supabase) return { error: 'Supabase is not configured yet.' }
        const { error } = await supabase.auth.signUp({
          email,
          password,
          options: { data: { full_name: fullName, role } },
        })
        return { error: error?.message ?? null }
      },
      async signOut() {
        if (supabase) await supabase.auth.signOut()
      },
      async updateProfile(attrs) {
        if (!supabase) return { error: 'Supabase is not configured yet.' }
        const { error } = await supabase.auth.updateUser({ data: attrs })
        return { error: error?.message ?? null }
      },
      async getToken() {
        if (!supabase) return null
        const { data } = await supabase.auth.getSession()
        return data.session?.access_token ?? null
      },
    }
  }, [user, session, loading])

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}

export function useAuth(): AuthState {
  const ctx = useContext(AuthContext)
  if (!ctx) throw new Error('useAuth must be used inside <AuthProvider>')
  return ctx
}
