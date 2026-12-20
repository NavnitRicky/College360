import type { ReactNode } from 'react'
import { Inbox } from 'lucide-react'

/** Honest empty state — used wherever real data is absent. Never invents content.
 *  Premium treatment: icon in a tinted circle, clear title, helpful
 *  description, one real action. */
export function EmptyState({
  title,
  description,
  action,
  icon,
}: {
  title: string
  description?: string
  action?: ReactNode
  icon?: ReactNode
}) {
  return (
    <div className="empty-state">
      <div className="empty-state-icon">{icon ?? <Inbox className="h-6 w-6" aria-hidden />}</div>
      <h3 className="max-w-full break-words text-base font-semibold tracking-tight text-slate-900">{title}</h3>
      {description && <p className="mt-1 max-w-md break-words text-sm leading-relaxed text-slate-600">{description}</p>}
      {action && <div className="mt-5 flex w-full max-w-full flex-wrap items-center justify-center gap-2">{action}</div>}
    </div>
  )
}
