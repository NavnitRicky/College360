import { useState, type ReactNode } from 'react'

export interface TabItem {
  id: string
  label: string
  content: ReactNode
}

/** Simple accessible tab list — content is rendered only for the active tab. */
export function Tabs({ tabs, defaultTab }: { tabs: TabItem[]; defaultTab?: string }) {
  const [active, setActive] = useState(defaultTab ?? tabs[0]?.id)
  const current = tabs.find((t) => t.id === active) ?? tabs[0]
  return (
    <div>
      <div
        role="tablist"
        aria-label="College details"
        className="flex max-w-full gap-1 overflow-x-auto border-b border-slate-200 pb-px"
      >
        {tabs.map((t) => (
          <button
            key={t.id}
            role="tab"
            aria-selected={active === t.id}
            onClick={() => setActive(t.id)}
            className={`min-h-11 shrink-0 whitespace-nowrap rounded-t-lg px-3 py-2.5 text-sm font-medium transition focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 ${
              active === t.id
                ? 'border-b-2 border-royal text-royal'
                : 'text-muted hover:text-ink'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>
      <div role="tabpanel" className="py-5">
        {current?.content}
      </div>
    </div>
  )
}
