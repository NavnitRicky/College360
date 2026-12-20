import { Link } from 'react-router-dom'
import { Compass, SearchX } from 'lucide-react'
import { EmptyState } from '../components/EmptyState'

export function NotFoundPage() {
  return (
    <div className="container-x py-12 sm:py-20">
      <EmptyState
        title="Page not found"
        description="The page you’re looking for doesn’t exist or was moved. Check the address, or head back to somewhere that does exist."
        icon={<SearchX className="h-6 w-6" aria-hidden />}
        action={
          <span className="flex w-full flex-col items-stretch gap-3 sm:w-auto sm:flex-row sm:flex-wrap sm:justify-center">
            <Link to="/" className="btn-primary w-full justify-center sm:w-auto">
              <Compass className="h-4 w-4" aria-hidden /> Back to Home
            </Link>
            <Link to="/explore" className="btn-secondary w-full justify-center sm:w-auto">
              Explore colleges
            </Link>
          </span>
        }
      />
    </div>
  )
}
