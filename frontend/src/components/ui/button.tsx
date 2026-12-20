import { type ButtonHTMLAttributes, forwardRef } from 'react'

type Variant = 'primary' | 'secondary' | 'outline' | 'ghost' | 'ghostLight' | 'danger'
type Size = 'sm' | 'md' | 'lg'

const variants: Record<Variant, string> = {
  // Shared system: primary is Indigo #1E2A78, hover Deep Navy #0B1F4B.
  primary: 'bg-[#1E2A78] text-white hover:bg-[#0B1F4B] shadow-sm',
  // Secondary is a white button with a slate border (works on light and dark).
  secondary: 'border border-slate-300 bg-white text-slate-900 hover:bg-slate-50',
  outline: 'border border-slate-300 bg-white text-ink hover:border-navy hover:bg-slate-50 hover:text-navy',
  ghost: 'text-ink hover:bg-slate-100',
  // For use on dark backgrounds — transparent bg, white text/border.
  ghostLight: 'border border-white/40 bg-transparent text-white hover:bg-white/10 hover:text-white',
  danger: 'bg-danger text-white hover:bg-red-700',
}

const sizes: Record<Size, string> = {
  sm: 'min-h-10 px-3 text-xs sm:min-h-8 sm:h-8',
  md: 'min-h-11 px-4 text-sm sm:min-h-10 sm:h-10',
  lg: 'h-12 px-6 text-base',
}

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: Variant
  size?: Size
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(
  ({ variant = 'primary', size = 'md', className = '', type = 'button', ...props }, ref) => (
    <button
      ref={ref}
      type={type}
      className={`inline-flex max-w-full items-center justify-center gap-2 rounded-xl text-center font-medium transition disabled:cursor-not-allowed disabled:opacity-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2 ${variants[variant]} ${sizes[size]} ${className}`}
      {...props}
    />
  ),
)
Button.displayName = 'Button'
