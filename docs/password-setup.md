# Invitation and recovery password setup

Local implementation only: deploy and verify the deployed build before asking
the waiting reader to open a link. No email, live Auth or database operation is
performed by implementation/testing. The existing onboarding, preservation,
approval and device gates still apply; password setup is not library approval.

## Operator steps, only after deployment

1. Keep public signup and anonymous sign-in disabled. Keep Site URL at the
   correct application root:
   `https://peterle95.github.io/books-to-read/`.
   Add this **exact** additional allowed redirect (no wildcard):
   `https://peterle95.github.io/books-to-read/password-setup.html`.
   For another deployment, substitute its actual HTTPS application root in both.
2. Verify both the root and `password-setup.html` serve the deployed revision.
   Close/update stale installed tabs before onboarding; an old cached root
   cannot provide this new callback isolation. Preserve local backups/pending
   work; do not clear browser data.
3. Use Supabase's normal administrative invitation flow, with redirect-to set to
   that exact `password-setup.html` URL when the interface supports it. If the
   dashboard uses Site URL instead, the updated root also isolates implicit
   invite/recovery/error callbacks before starting any library code.
   Keep the default Supabase verification link (`ConfirmationURL`) behavior:
   this client accepts the resulting `#access_token=…&type=invite` or
   `type=recovery`, not custom token-hash templates or PKCE/code redirects.
   Never paste invitation links/tokens into chat, screenshots or issues.
4. Privately supply the intended project's HTTPS `*.supabase.co` URL and its
   **publishable** `sb_publishable_…` key from the project's Connect/API settings.
   The reader enters these on setup and explicitly verifies the session.
   No destination or configuration is accepted from callback parameters.
   The form's URL/key syntax validation is not proof of project ownership:
   the trusted operator must verify the exact project/key pair out of band.
   Never use a secret/service-role key.
5. Tell the waiting reader **after deployment is confirmed**:
   “Open your invitation privately, enter the project details I supplied,
   verify the session, choose and confirm your password. Then return to Reading
   Plan and sign in under Settings → Connection and recovery.”
   If the invitation has already been used, has expired, or only verified the
   email in the old build, open `password-setup.html` directly and request a
   recovery email for the same invited address. Do not create another account.
   This is an explicit user action which sends mail, not a deployment step.
6. Recovery requests use `/auth/v1/recover` with the exact dedicated-page
   `redirect_to`. Use the latest recovery link privately. The UI gives the same
   message for unknown addresses, rate limits and failures; no message proves
   delivery/account existence. Check spam, SMTP availability and hosted rate
   limits privately; avoid repeated requests. CAPTCHA/MFA/reauthentication
   challenges are not implemented here: contact the operator on failure; do not
   disable security controls to bypass them.
7. Normal password login still calls `read_plan` before committing a connection.
   An unapproved reader cannot select a library. Apply only the separately
   authorized second-reader approval procedure, then retry normal login.
   Setup never approves a reader or creates/copies/uploads a reading plan.

## Security and verification boundary

The early root script scrubs query/fragment with `replaceState`, including
malformed/error/unsupported callbacks. Callback access tokens stay in a private
closure, are validated online with `GET /auth/v1/user`, then used solely for
`PUT /auth/v1/user` with the new password. Refresh tokens are not read or used.
The temporary access token and password inputs are discarded after the update
attempt or on leaving; reload requires a new link. No global/local signout
request is made, to avoid disturbing existing sessions. Discarding credentials
does not revoke the server session or JWT; normal Auth expiry still applies.

No storage API, reader selector, broadcast, library script, RPC, automatic
refresh or sync runs in setup. Existing same-profile credentials, libraries and
other tabs remain unchanged. Other already-open app tabs can continue their
own existing sync; setup neither starts nor stops those tabs.
Secrets are never rendered/logged by this code or put in storage. A query-based
unsupported link may already have reached hosting logs before JavaScript can
scrub it; use supported fragment callbacks, never custom query-token links.
Same-origin malicious scripts/browser extensions and compromised operator
configuration are outside this client-side isolation guarantee.

Modern Web Guidance informed native labels, password autocomplete, required
fields, submit-time confirmation and status announcements. Client constraints
are UX only; Supabase enforces password policy and token validity.

Primary references checked 2026-12-13:

- https://supabase.com/changelog.md (no applicable browser Auth API breaking change)
- https://supabase.com/docs/guides/auth/passwords
- https://supabase.com/docs/guides/auth/redirect-urls
- https://github.com/supabase/auth/blob/master/openapi.yaml (`GET/PUT /user`, `POST /recover`)

Browser tests use synthetic HTTP fixtures only. Hosted email delivery,
verification redirects, real JWT validation/password policy and installed-device
rollout remain unverified. No SQL change is needed for this surface.

## Local verification, 2026-12-13

- `npm.cmd ci`: passed, no dependency/lockfile changes.
- Initial `npx.cmd playwright test web-tests/password-setup.spec.js --reporter=line`:
  expected red (missing setup heading before implementation).
- `npx.cmd playwright test web-tests/password-setup.spec.js web-tests/reader-isolation.spec.js web-tests/sync.spec.js web-tests/updates-and-backups.spec.js --reporter=line`:
  66 passed (17 initial setup checks plus 49 existing isolation/sync/update checks).
- `npx.cmd playwright test web-tests/password-setup.spec.js web-tests/release.spec.js --reporter=line`:
  31 passed after fail-closed startup/password-field cleanup (20 setup + 11 release).
- Final `npx.cmd playwright test web-tests/password-setup.spec.js --reporter=line`:
  21 passed, including completed setup followed by denied normal-login approval.
- Broad regression selection (all specs except setup, reader-isolation, sync,
  updates-and-backups and release): 244 passed, 5 failed. Four partner-viewing
  failures exposed the sandbox's dependency on the declarative script list in
  `index.html`. Restored that list as inert entries, activated only after the
  callback gate clears; the sandbox still activates only its existing whitelist.
  The fifth failure was a quarter-visual timeout; no assertion/timeout was changed.
- After that correction,
  `npx.cmd playwright test web-tests/password-setup.spec.js web-tests/partner-viewing.spec.js web-tests/quarter-visual-parity.spec.js --reporter=line`:
  all 41 passed, including all 16 partner tests and the unchanged visual checks.
- Final complete suite, port 4193:
  `npx.cmd playwright test --reporter=line --output=C:/Users/molze/AppData/Local/Temp/opencode/books-invite-final-all-results`:
  **330 passed in 16.7 minutes**, one worker, zero retries, including all 21 setup
  checks, partner isolation and the previously timed-out visual check.
- `npm.cmd run build`: passed, 23 browser scripts and required site files.
- `git diff --check`: passed.

Counts overlap and are not additive. All browser tests used loopback servers
(ports 4192/4193), synthetic identities and intercepted Auth responses. An initial
expanded-suite launch found duplicate test titles; unique synthetic callback
titles corrected that test-definition error without weakening assertions.
