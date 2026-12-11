import { Link } from 'react-router-dom'
import { Compass, SearchX } from 'lucide-react'
import { EmptyState } from '../components/EmptyState'

export function NotFoundPage() {
  return (
    <div className="container-x py-20">
      <EmptyState
        title="Page not found"
        description="The page you’re looking for doesn’t exist or was moved. Check the address, or head back to somewhere that does exist."
        icon={<SearchX className="h-6 w-6" aria-hidden />}
        action={
          <span className="flex flex-wrap justify-center gap-3">
            <Link to="/" className="btn-primary">
              <Compass className="h-4 w-4" aria-hidden /> Back to Home
            </Link>
            <Link to="/explore" className="btn-secondary">
              Explore colleges
            </Link>
          </span>
        }
      />
    </div>
  )
}
