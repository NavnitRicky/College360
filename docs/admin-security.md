# Super admin security

How super admin access to College360 is protected, what is enforced in
code, and the manual hardening steps that only the account/host owner
can do. Written plainly, with honest limits at the end.

## Do I need a special or "secure" browser for /admin?

No. There is no dedicated admin browser, secret URL, or special
software required, and using one would not be what protects the
dashboard.

- **Security comes from the server, not the browser.** Every admin API
  request is authorised on the backend: the caller must present a valid
  Supabase session (JWT) whose email is listed in the backend's
  `SUPER_ADMIN_EMAILS` environment variable. A browser cannot grant
  itself that — it can only present whatever session you signed in with.
- **Knowing the URL grants nothing.** Anyone can open `/admin`; a
  signed-out visitor is asked to log in, and a signed-in non-admin gets
  "You are not authorised" because the API answers 403. The page itself
  contains no admin data — everything it shows comes from API calls the
  server checks one by one.
- **Browser choice is hygiene, not a boundary.** An up-to-date browser
  on your own device is the sensible default. A private/incognito
  window is useful on a shared computer so the session is not left
  behind (see the checklist) — but incognito does not make a non-admin
  into an admin, and a normal window does not weaken a real admin
  session. What matters is who can sign in as the admin account, and
  whether that session is left unattended.

## What is enforced in code

Super admin = the authenticated user's email appears in the backend
env var `SUPER_ADMIN_EMAILS` (comma-separated, compared trimmed and
lowercased; `backend/src/middleware/requireAdmin.ts`). There is no
role flag in the database and nothing in the frontend decides who is
an admin — the frontend only displays what the API allows.

Route groups guarded server-side:

- **Super admin dashboard API** (`backend/src/routes/superAdmin.ts`):
  the whole router runs `requireAuth` then `requireSuperAdmin` —
  overview, review queue, claims, users, colleges, verifications,
  reports, payments/refunds, audit log.
- **Student Connect admin endpoints** (`/admin/*` in
  `backend/src/routes/studentConnect.ts`): each guarded with
  `requireAuth` + `requireSuperAdmin` — mentor approvals, pricing and
  commission settings, bookings/refunds management.
- **Discovery/college-profile admin** (`backend/src/routes/discoveryAdmin.ts`):
  super-admin-only actions check `requireSuper`; college-scoped actions
  check `assertCollegeAccess` (super admin, or a college admin of that
  specific college only).
- **Cutoff management** (`backend/src/routes/cutoffs.ts`): write
  endpoints require `requireSuperAdmin`.

On top of that, when the backend env var `SUPER_ADMIN_REQUIRE_MFA=true`
is set, super admin APIs additionally require an **MFA-verified
session**: the JWT must be at authenticator assurance level `aal2`
(the user completed a TOTP/authenticator step), otherwise the API
answers `403` with code `mfa_required`. The `/admin` page recognises
that refusal and shows an "MFA verification required" state with a
sign-out button instead of the generic not-authorised message. Leave
the flag off until every admin account has enrolled TOTP (below), or
admins lock themselves out.

## Session handling

- Sign-in is Supabase Auth (email/password) via supabase-js in the
  frontend. The session is persisted in the browser and auto-refreshed,
  like a normal logged-in website.
- The frontend sends the session JWT as a Bearer token. The backend
  verifies it **server-side on every request** with
  `supabase.auth.getUser(token)` (`backend/src/lib/auth.ts`) — it never
  trusts a role, email, or flag sent by the client.
- **Admin idle timeout (frontend):** on the `/admin` page only, 30
  minutes without mouse, keyboard, touch, or scroll activity signs the
  user out, clears cached admin data, and returns to `/login`. The
  page header states this. Normal users and other pages are
  unaffected. This protects against an unattended, signed-in admin tab;
  it is hygiene layered on top of the server checks, not a substitute
  for them — someone actively using a stolen session is not stopped by
  an idle timer.

## Manual hardening checklist (owner actions)

These cannot be done in code; they are account/host settings.

- [ ] **Strong, unique password** for the admin account — not reused
      anywhere else, ideally generated and stored in a password manager.
- [ ] **Enrol MFA/TOTP** for every account in `SUPER_ADMIN_EMAILS`
      (Supabase Auth supports TOTP enrolment; the user enrols an
      authenticator app on their account), verify a sign-in completes
      the authenticator step, **then** set `SUPER_ADMIN_REQUIRE_MFA=true`
      on the backend host (e.g. Render → backend service → Environment)
      and redeploy/restart so it takes effect. Order matters: flag
      first = lockout.
- [ ] **Supabase Auth settings** (Dashboard → Authentication):
      review JWT expiry (shorter = a stolen token dies sooner, at the
      cost of more refreshes), and if the project's plan supports them,
      set a session timebox and/or inactivity timeout so sessions
      cannot live forever. Availability of these controls depends on
      the Supabase plan — check what the dashboard actually offers
      rather than assuming.
- [ ] **Keep `SUPER_ADMIN_EMAILS` minimal** — only people who truly
      need full admin. Every address on that list is a full-access key;
      remove people promptly when they no longer need it, and change it
      only on the backend host, never in frontend env vars.
- [ ] **Never share the admin account.** One person, one account; add
      a second email to `SUPER_ADMIN_EMAILS` instead of sharing a
      password, so access can be revoked per person and the audit log
      means something.
- [ ] **Shared computers:** use a private/incognito window and close
      it when done, or sign out explicitly. This is hygiene to avoid
      leaving a live session behind — not a security boundary in
      itself.
- [ ] **Protect the keys:** the Supabase service-role key bypasses
      row-level security and must only ever live in backend env vars.
      If it (or `RAZORPAY_KEY_SECRET`, etc.) is ever leaked — committed
      to git, pasted somewhere public, sent to the wrong person —
      rotate it in the Supabase dashboard immediately and update the
      backend host; rotating is the only fix, deleting the message is
      not.
- [ ] **Keep the email account itself secure** — password reset flows
      make the mailbox a master key. It deserves the same strong
      password + MFA treatment.

## Honest limits

- If someone obtains the admin password **and** (when enabled) passes
  MFA, or steals a live session token from a compromised device, the
  server cannot distinguish them from the real admin. MFA, the idle
  timeout, and short session settings shrink that risk; they do not
  eliminate it.
- The 30-minute idle sign-out only runs while the `/admin` page is open
  in a browser tab. It does not revoke sessions on other devices or
  tabs, and closing the tab does not sign the account out — the
  persisted session remains until it expires or is signed out. On a
  shared machine, sign out (or use incognito) rather than just closing
  the tab.
- `SUPER_ADMIN_REQUIRE_MFA` only helps once TOTP is actually enrolled
  and the flag is set on the deployed backend; until then, password
  strength is the only factor. Likewise, Supabase session timebox /
  inactivity controls depend on plan support and must be verified in
  the dashboard.
- Admin actions are recorded in the audit log, which helps detect and
  reconstruct misuse after the fact; it does not prevent it.
