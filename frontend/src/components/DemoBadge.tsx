import { FlaskConical } from 'lucide-react'
import { Badge } from './ui/badge'

/**
 * DemoBadge — shown wherever a numeric value (fees, packages, NIRF rank,
 * cutoffs) comes from seed data with verification_status 'demo'.
 * Per the contract, demo numerics must NEVER be presented as real.
 */
export function DemoBadge({ className = '' }: { className?: string }) {
  return (
    <Badge tone="amber" className={`max-w-full break-words text-left leading-tight ${className}`} title="This value is sample data from the seed set and has not been verified.">
      <FlaskConical className="h-3 w-3 shrink-0" aria-hidden />
      Demo data — not verified
    </Badge>
  )
}

/** Render the demo badge only when the record is demo-verified. */
export function DemoBadgeIf({ status, className = '' }: { status?: string | null; className?: string }) {
  if (status !== 'demo') return null
  return <DemoBadge className={className} />
}
