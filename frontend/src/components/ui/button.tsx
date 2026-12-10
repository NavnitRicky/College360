import { type ButtonHTMLAttributes, forwardRef } from 'react'

type Variant = 'primary' | 'secondary' | 'outline' | 'ghost' | 'ghostLight' | 'danger'
type Size = 'sm' | 'md' | 'lg'

const variants: Record<Variant, string> = {
  primary:
    'bg-navy text-white hover:bg-indigo shadow-soft focus-visible:ring-navy',
  secondary:
    'bg-royal text-white hover:bg-blue-700 focus-visible:ring-royal',
  outline:
    'border border-slate-300 bg-white text-ink hover:border-navy hover:text-navy focus-visible:ring-navy',
  ghost: 'text-ink hover:bg-slate-100 focus-visible:ring-navy',
  // For use on dark backgrounds — transparent bg, white text/border.
  ghostLight:
    'border border-white/40 bg-transparent text-white hover:bg-white/10 hover:text-white focus-visible:ring-white',
  danger: 'bg-danger text-white hover:bg-red-700 focus-visible:ring-danger',
}

const sizes: Record<Size, string> = {
  sm: 'h-8 px-3 text-xs',
  md: 'h-10 px-4 text-sm',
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
      className={`inline-flex items-center justify-center gap-2 rounded-lg font-semibold transition disabled:cursor-not-allowed disabled:opacity-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 ${variants[variant]} ${sizes[size]} ${className}`}
      {...props}
    />
  ),
)
Button.displayName = 'Button'
