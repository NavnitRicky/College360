import { useState, type FormEvent } from 'react'
import { Mail, Send } from 'lucide-react'
import { Button } from '../components/ui/button'
import { Input, Textarea } from '../components/ui/input'

/**
 * Contact page. Phase 1 has no email backend, so the form does NOT pretend
 * to send anything: submitting opens the user's own mail client with a
 * pre-filled message (mailto), and the page says so plainly.
 */
export function ContactPage() {
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [message, setMessage] = useState('')
  const [notice, setNotice] = useState<string | null>(null)

  const onSubmit = (e: FormEvent) => {
    e.preventDefault()
    const subject = encodeURIComponent(`College360 enquiry from ${name || 'a visitor'}`)
    const body = encodeURIComponent(`Name: ${name}\nEmail: ${email}\n\n${message}`)
    setNotice('Opening your email app — College360 has no contact-form backend yet, so your message is sent through your own email client.')
    window.location.href = `mailto:hello@college360.in?subject=${subject}&body=${body}`
  }

  return (
    <div className="container-x max-w-2xl py-8 sm:py-12">
      <h1 className="page-title">Contact us</h1>
      <p className="page-subtitle">
        Questions about College360, a correction to a listing, or feedback? Send us a message.
      </p>

      <div className="mt-6 rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-800">
        <strong>Note:</strong> College360 has no contact-form backend yet. Submitting this
        form opens your own email app with a pre-filled message — nothing is sent
        from this site.
      </div>

      <form onSubmit={onSubmit} className="card mt-6 space-y-4 p-4 sm:p-6">
        <div>
          <label htmlFor="contact-name" className="label">Your name</label>
          <Input id="contact-name" value={name} onChange={(e) => setName(e.target.value)} required placeholder="Full name" />
        </div>
        <div>
          <label htmlFor="contact-email" className="label">Your email</label>
          <Input id="contact-email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} required placeholder="you@example.com" />
        </div>
        <div>
          <label htmlFor="contact-message" className="label">Message</label>
          <Textarea id="contact-message" value={message} onChange={(e) => setMessage(e.target.value)} required placeholder="How can we help?" />
        </div>
        <Button type="submit" size="lg" className="w-full sm:w-auto">
          <Send className="h-4 w-4" aria-hidden /> Open email app to send
        </Button>
        {notice && (
          <p className="text-sm text-slate-600" role="status">{notice}</p>
        )}
      </form>

      <p className="mt-6 flex flex-wrap items-center gap-2 text-sm text-slate-600">
        <Mail className="h-4 w-4 shrink-0 text-royal" aria-hidden />
        Prefer email directly? Write to{' '}
        <a href="mailto:hello@college360.in" className="break-all font-semibold text-royal hover:underline">hello@college360.in</a>
      </p>
    </div>
  )
}
