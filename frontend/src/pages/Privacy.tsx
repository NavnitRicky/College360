export function PrivacyPage() {
  return (
    <div className="container-x max-w-3xl py-8 sm:py-12">
      <h1 className="page-title">Privacy policy</h1>
      <p className="mt-2 text-sm text-slate-600">Last updated: December 2026</p>

      <div className="mt-6 space-y-6 break-words text-sm leading-relaxed text-slate-600">
        <section>
          <h2 className="text-base font-semibold text-slate-900">What we collect</h2>
          <p className="mt-1">
            If you create an account, we store your email address, the name you provide,
            and your role (student, current student, alumni or parent). If you save
            colleges or comparisons, those choices are stored against your account.
            Browsing the site without an account does not require any personal information.
            Recently viewed colleges are stored only in your own browser (localStorage)
            and are never sent to our servers.
          </p>
        </section>
        <section>
          <h2 className="text-base font-semibold text-slate-900">How we use it</h2>
          <p className="mt-1">
            Your account details are used only to sign you in and to show you your saved
            colleges, comparisons and profile. We do not sell personal data, and we do
            not use it for advertising.
          </p>
        </section>
        <section>
          <h2 className="text-base font-semibold text-slate-900">Authentication</h2>
          <p className="mt-1">
            Authentication is provided by Supabase. Passwords are handled by Supabase Auth
            and are never stored in plain text by College360. Your session token is used
            only to authorise requests for your own saved items.
          </p>
        </section>
        <section>
          <h2 className="text-base font-semibold text-slate-900">Your choices</h2>
          <p className="mt-1">
            You can edit your name and role from the Dashboard, remove saved colleges
            and comparisons at any time, and clear recently viewed colleges by clearing
            your browser storage. To delete your account, contact us from the Contact page.
          </p>
        </section>
        <section>
          <h2 className="text-base font-semibold text-slate-900">Contact</h2>
          <p className="mt-1">
            Privacy questions can be sent via the Contact page.
          </p>
        </section>
      </div>
    </div>
  )
}
