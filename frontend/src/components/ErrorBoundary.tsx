// ErrorBoundary — catches render crashes anywhere below it and shows an
// honest recovery screen instead of a blank page (audit finding: the app
// had no error boundary). The user can go home or reload; the error is
// logged to the console for diagnosis.
import { Component, type ReactNode } from 'react'
import { AlertTriangle } from 'lucide-react'
import { Button } from './ui/button'

interface Props {
  children: ReactNode
}

interface State {
  error: Error | null
}

export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null }

  static getDerivedStateFromError(error: Error): State {
    return { error }
  }

  componentDidCatch(error: Error): void {
    // eslint-disable-next-line no-console
    console.error('College360 render error:', error)
  }

  render(): ReactNode {
    if (this.state.error) {
      return (
        <div className="flex min-h-screen items-center justify-center bg-slate-50 px-4 py-6">
          <div className="w-full min-w-0 max-w-md rounded-2xl border border-slate-200 bg-white p-5 text-center shadow-sm sm:p-8">
            <span className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-red-50 text-red-600">
              <AlertTriangle className="h-6 w-6" aria-hidden />
            </span>
            <h1 className="mt-4 text-xl font-bold tracking-tight text-slate-900">Something went wrong</h1>
            <p className="mt-2 text-sm text-slate-600">
              This page hit an unexpected error. Your data is safe — try reloading, or go back to the
              home page.
            </p>
            <div className="mt-6 flex flex-col justify-center gap-2 sm:flex-row">
              <Button className="w-full sm:w-auto" onClick={() => window.location.reload()}>Reload the page</Button>
              <Button variant="outline" className="w-full sm:w-auto" onClick={() => (window.location.href = '/')}>
                Go home
              </Button>
            </div>
          </div>
        </div>
      )
    }
    return this.props.children
  }
}
