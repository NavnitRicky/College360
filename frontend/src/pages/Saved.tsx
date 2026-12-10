import { Link } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Bookmark } from 'lucide-react'
import { api } from '../lib/api'
import { useAuth } from '../context/AuthContext'
import { CollegeCard } from '../components/CollegeCard'
import { EmptyState } from '../components/EmptyState'
import { ErrorState } from '../components/ErrorState'
import { CollegeCardSkeleton } from '../components/LoadingSkeleton'
import { Button } from '../components/ui/button'

export function SavedPage() {
  const { getToken } = useAuth()
  const queryClient = useQueryClient()

  const saved = useQuery({
    queryKey: ['saved'],
    queryFn: async () => {
      const token = await getToken()
      if (!token) return { data: [] as never[] }
      return api.listSaved(token)
    },
  })

  const unsave = async (collegeId: string) => {
    const token = await getToken()
    if (!token) return
    await api.unsaveCollege(token, collegeId)
    await queryClient.invalidateQueries({ queryKey: ['saved'] })
  }

  return (
    <div className="container-x py-8">
      <h1 className="flex items-center gap-2 text-3xl font-extrabold text-ink">
        <Bookmark className="h-7 w-7 text-royal" aria-hidden /> Saved colleges
      </h1>
      <p className="mt-1 text-muted">Colleges you bookmarked, stored against your account.</p>

      <div className="mt-6">
        {saved.isPending ? (
          <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
            {Array.from({ length: 6 }).map((_, i) => (
              <CollegeCardSkeleton key={i} />
            ))}
          </div>
        ) : saved.isError ? (
          <ErrorState error={saved.error} onRetry={() => saved.refetch()} title="Could not load saved colleges" />
        ) : saved.data.data.length === 0 ? (
          <EmptyState
            title="No saved colleges yet"
            description="Tap the bookmark icon on any college to save it here."
            action={<Link to="/explore"><Button>Explore colleges</Button></Link>}
          />
        ) : (
          <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
            {saved.data.data.map((c) => (
              <CollegeCard key={c.id} college={c} saved onToggleSave={() => unsave(c.id)} />
            ))}
          </div>
        )}
      </div>
    </div>
  )
}
