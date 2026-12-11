import { useState } from 'react'
import { Link } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Controller, useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import { Bell, Bookmark, CalendarClock, CalendarCog, FileText, GraduationCap, ListChecks, MessageSquare, MessagesSquare, Pencil, Scale, Sparkles, Trash2, User, UserCheck, Users } from 'lucide-react'
import { api } from '../lib/api'
import { useAuth } from '../context/AuthContext'
import { USER_ROLES } from '../lib/types'
import { EmptyState } from '../components/EmptyState'
import { ErrorState } from '../components/ErrorState'
import { LoadingSkeleton } from '../components/LoadingSkeleton'
import { CollegeCard } from '../components/CollegeCard'
import { Button } from '../components/ui/button'
import { Input, Select } from '../components/ui/input'
import { Card, CardContent, CardHeader } from '../components/ui/card'
import { Badge } from '../components/ui/badge'

const profileSchema = z.object({
  full_name: z.string().min(2, 'Please enter your full name.'),
  role: z.enum(['student', 'current_student', 'alumni', 'parent']),
})

type ProfileValues = z.infer<typeof profileSchema>

export function DashboardPage() {
  const { user, role, getToken, updateProfile } = useAuth()
  const queryClient = useQueryClient()
  const [editing, setEditing] = useState(false)
  const [profileMsg, setProfileMsg] = useState<string | null>(null)

  const saved = useQuery({
    queryKey: ['saved'],
    queryFn: async () => {
      const token = await getToken()
      if (!token) return { data: [] as never[] }
      return api.listSaved(token)
    },
  })
  const comparisons = useQuery({
    queryKey: ['comparisons'],
    queryFn: async () => {
      const token = await getToken()
      if (!token) return { data: [] as never[] }
      return api.listComparisons(token)
    },
  })

  const {
    register,
    handleSubmit,
    control,
    formState: { errors, isSubmitting },
  } = useForm<ProfileValues>({
    resolver: zodResolver(profileSchema),
    defaultValues: {
      full_name: (user?.user_metadata?.full_name as string | undefined) ?? '',
      role: role ?? 'student',
    },
  })

  const onSaveProfile = async (values: ProfileValues) => {
    setProfileMsg(null)
    const { error } = await updateProfile({ full_name: values.full_name, role: values.role })
    if (error) {
      setProfileMsg(error)
    } else {
      setProfileMsg('Profile updated.')
      setEditing(false)
    }
  }

  const deleteComparison = async (id: string) => {
    const token = await getToken()
    if (!token) return
    await api.deleteComparison(token, id)
    await queryClient.invalidateQueries({ queryKey: ['comparisons'] })
  }

  const unsave = async (collegeId: string) => {
    const token = await getToken()
    if (!token) return
    await api.unsaveCollege(token, collegeId)
    await queryClient.invalidateQueries({ queryKey: ['saved'] })
  }

  const fullName = (user?.user_metadata?.full_name as string | undefined) ?? ''
  const roleLabel = USER_ROLES.find((r) => r.value === role)?.label ?? 'Not set'

  return (
    <div className="container-x py-8">
      <h1 className="text-3xl font-extrabold text-ink">Dashboard</h1>
      <p className="mt-1 text-muted">Your saved colleges, comparisons and profile.</p>

      <div className="mt-6 grid gap-5 lg:grid-cols-[320px_1fr]">
        {/* Profile summary */}
        <div className="space-y-5">
          <Card>
            <CardHeader title="Profile" action={
              <Button variant="ghost" size="sm" onClick={() => setEditing((v) => !v)}>
                <Pencil className="h-4 w-4" aria-hidden /> {editing ? 'Cancel' : 'Edit'}
              </Button>
            } />
            <CardContent>
              <div className="flex items-center gap-3">
                <span className="flex h-12 w-12 items-center justify-center rounded-full bg-navy text-white">
                  <User className="h-6 w-6" aria-hidden />
                </span>
                <div>
                  <p className="font-bold text-ink">{fullName || 'No name set'}</p>
                  <p className="text-sm text-muted">{user?.email}</p>
                  <Badge tone="navy" className="mt-1">{roleLabel}</Badge>
                </div>
              </div>
              {editing && (
                <form onSubmit={handleSubmit(onSaveProfile)} className="mt-5 space-y-3" noValidate>
                  <div>
                    <label htmlFor="profile-name" className="label">Full name</label>
                    <Input id="profile-name" {...register('full_name')} />
                    {errors.full_name && <p className="mt-1 text-sm text-danger">{errors.full_name.message}</p>}
                  </div>
                  <div>
                    <label htmlFor="profile-role" className="label">Role</label>
                    <Controller
                      name="role"
                      control={control}
                      render={({ field }) => (
                        <Select
                          id="profile-role"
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
                  <Button type="submit" disabled={isSubmitting}>
                    {isSubmitting ? 'Saving…' : 'Save profile'}
                  </Button>
                  {profileMsg && <p className="text-sm text-muted" role="status">{profileMsg}</p>}
                </form>
              )}
              {profileMsg && !editing && <p className="mt-3 text-sm text-muted" role="status">{profileMsg}</p>}
            </CardContent>
          </Card>

          {/* Network — Phase 2 */}
          <Card>
            <CardHeader title="Network" subtitle="Students, connections and messages." />
            <CardContent>
              <div className="flex flex-col gap-2">
                <Link to="/profile/edit">
                  <Button variant="outline" size="sm" className="w-full justify-start">
                    <Pencil className="h-4 w-4" aria-hidden /> Edit my profile
                  </Button>
                </Link>
                <Link to="/network">
                  <Button variant="outline" size="sm" className="w-full justify-start">
                    <Users className="h-4 w-4" aria-hidden /> Browse the student network
                  </Button>
                </Link>
                <Link to="/connections">
                  <Button variant="outline" size="sm" className="w-full justify-start">
                    <UserCheck className="h-4 w-4" aria-hidden /> My connections
                  </Button>
                </Link>
                <Link to="/messages">
                  <Button variant="outline" size="sm" className="w-full justify-start">
                    <MessageSquare className="h-4 w-4" aria-hidden /> Messages
                  </Button>
                </Link>
                <Link to="/community">
                  <Button variant="outline" size="sm" className="w-full justify-start">
                    <MessagesSquare className="h-4 w-4" aria-hidden /> Community
                  </Button>
                </Link>
              </div>
            </CardContent>
          </Card>

          {/* Your tools — Phases 3–6: mentoring, applications, counselling, AI. */}
          <Card>
            <CardHeader title="Your tools" subtitle="Mentoring, applications and more." />
            <CardContent>
              <div className="flex flex-col gap-2">
                <Link to="/mentors">
                  <Button variant="outline" size="sm" className="w-full justify-start">
                    <GraduationCap className="h-4 w-4" aria-hidden /> Find a mentor
                  </Button>
                </Link>
                <Link to="/sessions">
                  <Button variant="outline" size="sm" className="w-full justify-start">
                    <CalendarClock className="h-4 w-4" aria-hidden /> My sessions
                  </Button>
                </Link>
                <Link to="/applications">
                  <Button variant="outline" size="sm" className="w-full justify-start">
                    <FileText className="h-4 w-4" aria-hidden /> My applications
                  </Button>
                </Link>
                <Link to="/counselling">
                  <Button variant="outline" size="sm" className="w-full justify-start">
                    <ListChecks className="h-4 w-4" aria-hidden /> Counselling tracker
                  </Button>
                </Link>
                <Link to="/ai">
                  <Button variant="outline" size="sm" className="w-full justify-start">
                    <Sparkles className="h-4 w-4" aria-hidden /> AI assistant
                  </Button>
                </Link>
                <Link to="/mentor/availability">
                  <Button variant="outline" size="sm" className="w-full justify-start">
                    <CalendarCog className="h-4 w-4" aria-hidden /> Mentor availability
                  </Button>
                </Link>
              </div>
            </CardContent>
          </Card>

          {/* Notifications — real data only; none exists in Phase 1 */}
          <Card>
            <CardHeader title="Notifications" />
            <CardContent>
              <EmptyState
                title="No notifications yet"
                description="Notifications about saved colleges, exam dates and deadlines will appear here when they are available."
                icon={<Bell className="h-6 w-6" aria-hidden />}
              />
            </CardContent>
          </Card>
        </div>

        <div className="space-y-5">
          {/* Saved colleges */}
          <section>
            <div className="mb-3 flex items-center justify-between">
              <h2 className="flex items-center gap-2 text-xl font-bold text-ink">
                <Bookmark className="h-5 w-5 text-royal" aria-hidden /> Saved colleges
              </h2>
              <Link to="/saved" className="text-sm font-semibold text-royal hover:underline">View all →</Link>
            </div>
            {saved.isPending ? (
              <LoadingSkeleton lines={4} />
            ) : saved.isError ? (
              <ErrorState error={saved.error} onRetry={() => saved.refetch()} title="Could not load saved colleges" />
            ) : saved.data.data.length === 0 ? (
              <EmptyState
                title="No saved colleges yet"
                description="Tap the bookmark icon on any college to save it here."
                action={<Link to="/explore"><Button>Explore colleges</Button></Link>}
              />
            ) : (
              <div className="grid gap-5 sm:grid-cols-2">
                {saved.data.data.slice(0, 4).map((c) => (
                  <div key={c.id} className="flex flex-col gap-2">
                    <CollegeCard college={c} saved onToggleSave={() => unsave(c.id)} />
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* My comparisons */}
          <section>
            <h2 className="mb-3 flex items-center gap-2 text-xl font-bold text-ink">
              <Scale className="h-5 w-5 text-royal" aria-hidden /> My comparisons
            </h2>
            {comparisons.isPending ? (
              <LoadingSkeleton lines={3} />
            ) : comparisons.isError ? (
              <ErrorState error={comparisons.error} onRetry={() => comparisons.refetch()} title="Could not load comparisons" />
            ) : comparisons.data.data.length === 0 ? (
              <EmptyState
                title="No saved comparisons yet"
                description="Save a comparison from the Compare page and it will appear here."
                action={<Link to="/compare"><Button>Go to Compare</Button></Link>}
              />
            ) : (
              <div className="space-y-3">
                {comparisons.data.data.map((comp) => (
                  <div key={comp.id} className="card flex flex-wrap items-center justify-between gap-3 p-4">
                    <div>
                      <p className="font-semibold text-ink">{comp.name}</p>
                      <p className="text-sm text-muted">{comp.college_ids.length} colleges</p>
                    </div>
                    <div className="flex gap-2">
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => {
                          localStorage.setItem('college360:compare', JSON.stringify(comp.college_ids))
                          window.location.href = '/compare'
                        }}
                      >
                        Open
                      </Button>
                      <Button variant="ghost" size="sm" onClick={() => deleteComparison(comp.id)} aria-label={`Delete comparison ${comp.name}`}>
                        <Trash2 className="h-4 w-4 text-danger" aria-hidden />
                      </Button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      </div>
    </div>
  )
}
