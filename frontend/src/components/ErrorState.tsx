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
    <div className="flex flex-col items-center justify-center rounded-xl border border-red-100 bg-red-50 px-6 py-12 text-center">
      <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-full bg-white text-danger">
        <WifiOff className="h-6 w-6" aria-hidden />
      </div>
      <h3 className="text-base font-semibold text-ink">{title}</h3>
      <p className="mt-1 max-w-md text-sm text-muted">{message}</p>
      {onRetry && (
        <Button variant="primary" size="sm" className="mt-4" onClick={onRetry}>
          Try again
        </Button>
      )}
    </div>
  )
}
