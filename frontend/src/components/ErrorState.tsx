import { WifiOff } from 'lucide-react'
import { Button } from './ui/button'
import { ApiClientError } from '../lib/api'

/**
 * ErrorState — shown when the API is unreachable or returns an error.
 * Honest message, retry action, never fake data.
 */
export function ErrorState({
  error,
  onRetry,
  title = 'Something went wrong',
}: {
  error?: unknown
  onRetry?: () => void
  title?: string
}) {
  const message =
    error instanceof ApiClientError
      ? error.message
      : error instanceof Error
        ? error.message
        : 'The College360 server could not be reached. Please try again in a moment.'
  return (
    <div className="empty-state border-red-200 bg-red-50/60">
      <div className="mb-4 flex h-14 w-14 items-center justify-center rounded-full bg-white text-danger">
        <WifiOff className="h-6 w-6" aria-hidden />
      </div>
      <h3 className="max-w-full break-words text-base font-semibold tracking-tight text-slate-900">{title}</h3>
      <p className="mt-1 max-w-md break-words text-sm leading-relaxed text-slate-600">{message}</p>
      {onRetry && (
        <Button variant="primary" size="sm" className="mt-4 min-h-10 max-w-full text-center" onClick={onRetry}>
          Try again
        </Button>
      )}
    </div>
  )
}
