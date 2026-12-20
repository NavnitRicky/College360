import { useState, type FormEvent } from 'react'
import { useNavigate } from 'react-router-dom'
import { Search } from 'lucide-react'
import { Input } from './ui/input'
import { Button } from './ui/button'

/** Site-wide search — navigates to /explore with the query (and optional city). */
export function SearchBar({
  initialQuery = '',
  initialCity = '',
  size = 'md',
  className = '',
}: {
  initialQuery?: string
  initialCity?: string
  size?: 'md' | 'lg'
  className?: string
}) {
  const navigate = useNavigate()
  const [q, setQ] = useState(initialQuery)
  const [city, setCity] = useState(initialCity)

  const onSubmit = (e: FormEvent) => {
    e.preventDefault()
    const params = new URLSearchParams()
    if (q.trim()) params.set('q', q.trim())
    if (city.trim()) params.set('city', city.trim())
    navigate(`/explore${params.toString() ? `?${params}` : ''}`)
  }

  return (
    <form onSubmit={onSubmit} role="search" className={`flex flex-col gap-2 sm:flex-row ${className}`}>
      <div className="relative min-w-0 flex-1">
        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" aria-hidden />
        <Input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Search colleges, courses or exams…"
          aria-label="Search colleges, courses or exams"
          className={size === 'lg' ? 'h-12 pl-10 text-base' : 'pl-10'}
        />
      </div>
      <Input
        value={city}
        onChange={(e) => setCity(e.target.value)}
        placeholder="City (optional)"
        aria-label="City"
        className={size === 'lg' ? 'h-12 w-full min-w-0 sm:w-44' : 'w-full min-w-0 sm:w-44'}
      />
      <Button type="submit" size={size === 'lg' ? 'lg' : 'md'} className="w-full shrink-0 sm:w-auto">
        <Search className="h-4 w-4" aria-hidden /> Search
      </Button>
    </form>
  )
}
