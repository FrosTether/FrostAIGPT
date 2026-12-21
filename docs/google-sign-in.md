# FrozenGPT Google sign-in

This is an optional sign-in method for already-active members. It does not
create a user, bypass an invitation, match by email, or grant owner rights.
The member keeps the original sound key. Owners continue to use the sound key.

1. Apply the additive D1 migration `0008_google_login.sql`.
2. In an owner-controlled Google Cloud project, create a web OAuth client with
   the exact redirect URI `https://frozengpt.finux.tech/auth/google/callback`.
   Register a separate client for a separate staging origin. The app requests
   only `openid`, with no offline Google access.
3. Configure the Worker with `GOOGLE_SIGNIN_CLIENT_ID`, `GOOGLE_SIGNIN_CALLBACK`,
   and the secret `GOOGLE_SIGNIN_CLIENT_SECRET`. Keep the secret out of source,
   CI logs, and chat.
4. Configure private Worker secret `GOOGLE_SIGNIN_LINKS` as a JSON map of
   independently confirmed Google subject IDs (not email addresses) to
   existing active FrozenGPT account IDs. Do not map the owner. The numeric
   Google subject must be supplied through an owner-approved trusted identity
   workflow. An empty map denies all Google sign-ins.
5. Before public enablement, check the real redirect with one linked test
   member and one unlinked account; verify the member opens the same workspace
   and the unlinked account cannot log in. Internal tests use a local
   database and a signed Google response fixture, not live Google credentials.

Disable by removing `GOOGLE_SIGNIN_CLIENT_ID`. Removing a mapping prevents
new Google sign-ins; it does not terminate previously issued FrozenGPT sessions.
Google sign-in consent does not grant Gemini any access to FrozenGPT tools.
