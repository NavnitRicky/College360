import type { HTMLAttributes } from 'react'

type Tone = 'default' | 'navy' | 'blue' | 'violet' | 'cyan' | 'green' | 'amber' | 'red' | 'outline'

const tones: Record<Tone, string> = {
  default: 'bg-slate-100 text-slate-700',
  navy: 'bg-navy text-white',
  blue: 'bg-blue-100 text-blue-800',
  violet: 'bg-violet-100 text-violet-800',
  cyan: 'bg-cyan-100 text-cyan-800',
  green: 'bg-green-100 text-green-800',
  amber: 'bg-amber-100 text-amber-800',
  red: 'bg-red-100 text-red-800',
  outline: 'border border-slate-300 bg-white text-ink',
}

export function Badge({
  tone = 'default',
  className = '',
  children,
  ...props
}: HTMLAttributes<HTMLSpanElement> & { tone?: Tone }) {
  return (
    <span
      className={`inline-flex max-w-full items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium ${tones[tone]} ${className}`}
      {...props}
    >
      {children}
    </span>
  )
}
