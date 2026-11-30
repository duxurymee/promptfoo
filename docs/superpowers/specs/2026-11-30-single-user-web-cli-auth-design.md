# Single-user Web and CLI authentication

**Status:** Approved for implementation
**Date:** 2026-11-30

## Intent

Add a deployment-provisioned, single-owner account for a self-hosted Promptfoo
instance. The owner signs into the Web UI or CLI with the same username and
password. The credential is initialized in the instance database during
deployment; it is never stored as plaintext. The current Promptfoo Cloud API
Key login remains a separate capability.

## Goals

- Provision exactly one owner account from deployment secrets into the local
  SQLite/libSQL database.
- Give the Web UI a real password login and persistent server-validated session.
- Require that session for business APIs and Socket.IO used by the Web UI.
- Add a CLI login flow for the same account and require authentication before
  protected CLI commands run.
- Keep CLI command execution local; authentication adds an identity check and
  does not turn evals into remote jobs.
- Keep fresh deployments fail-closed when authentication is required but valid
  bootstrap credentials are absent.
- Preserve the current Cloud API Key flow and ordinary unauthenticated local
  eval usage when local-instance authentication is not enabled.

## Non-goals for this iteration

- Multiple users, roles, organization membership, SSO/OIDC, MFA, or password
  reset UI.
- Authentication for the standalone HTTP MCP server, direct Node.js library
  calls, or the separate GitHub Action. Those are later entry-point work.
- Changing CLI evaluations into remote evaluations. The CLI continues to run
  commands locally; a configured local-instance session gates those commands.
- Treating application authentication as an isolation boundary against the OS
  account that owns the process and database files.

## Current project constraints

- The self-hosted app is an Express server serving the React UI and API, with
  SQLite/libSQL state under `~/.promptfoo`; Docker mounts this directory for
  persistence and Helm defaults to one replica.
- There is no current local-user session system. `/login` and
  `promptfoo auth login` authenticate to Promptfoo Cloud with a Cloud API Key.
- The CLI runs commands directly; it does not route all work through the web
  server. A CLI session therefore needs an explicit configured instance URL and
  server validation step; the command itself continues to execute on the CLI
  host.
- The application already has Drizzle migrations, a CSRF middleware, React
  Router, and a global Commander `postAction` hook. The new CLI gate belongs
  before command actions, while help/version and local-auth commands remain
  reachable.

## Approaches considered

### A. Application-managed single-owner authentication — recommended

Store one account and revocable sessions in the application database. The web
server validates password login, sets an HttpOnly cookie, and guards APIs and
Socket.IO. The CLI logs into a configured instance and stores an opaque session
token locally; protected commands validate it with the instance before running.

This covers both requested entry points and keeps account/session semantics in
Promptfoo. It requires coordinated server, database, UI, CLI, and deployment
changes.

### B. Reverse-proxy or external identity authentication

Let an ingress or identity provider protect browser traffic. This fits an
organization that already operates OIDC, but it does not cover CLI commands
that execute locally and may not pass through the proxy. It would need a second
CLI credential design, so it does not meet the requested first iteration by
itself.

**Recommendation:** use A, with an optional future proxy/SSO integration.

## Proposed design

### Account provisioning and persistence

- Add a singleton owner table and a session table through Drizzle migrations.
  The owner record stores a username and a versioned password hash; session
  records store only hashes of random opaque tokens, expiry, creation time, and
  revocation state.
- When authentication is enabled, startup runs migrations and then provisions
  the owner from deployment credentials only if no owner exists. Use a minimum
  16-character password and Node's asynchronous `scrypt` with a random salt and
  versioned cost parameters. Compare derived values with a timing-safe compare.
- Prefer a mounted secret file for the initial password, with an environment
  variable fallback for environments that cannot mount secrets. Never log the
  password, hash, or raw session token.
- Seeding is idempotent. Changing deployment secrets does not silently replace
  an existing database password; password rotation is a separate explicit
  operation. Missing or incomplete credentials on a fresh auth-required
  deployment is a startup error, not a default account.
- Once an owner exists, authentication remains enabled even if the bootstrap
  environment variables are later omitted. A deliberate `PROMPTFOO_AUTH_DISABLE`
  break-glass setting is required to turn it off; ordinary restarts and logout
  cannot silently restore anonymous access.
- Docker exposes the auth-required setting and secret inputs. The Helm chart
  references an existing Kubernetes Secret rather than embedding a password in
  chart values. Database and session state stay on the existing persistent
  volume.

### Web login and protected server

- Make `/login` the local owner password page. Keep Cloud API Key login at a
  distinct route such as `/cloud-login`, retaining its existing API semantics.
  When local authentication is enabled, require the local owner session to view
  the Cloud credential page or mutate Cloud configuration; a Cloud API key
  never establishes or replaces the local owner session.
- Add local auth endpoints for login, session status, and logout. A successful
  web login sets a server-validated HttpOnly, SameSite cookie; use `Secure`
  when serving HTTPS. Logout revokes the database session and clears the cookie.
- Add a React route guard around all product pages, including Cloud credential
  configuration. Preserve a safe internal redirect after login. The local login
  page and static assets remain loadable before login so the browser can render
  the sign-in form.
- Put a server authentication middleware before business `/api/*` routes. Only
  the local login/session bootstrap endpoints and health check are public.
  Protect evaluation, provider, redteam, config, media, trace, user, version,
  Cloud-configuration, and OpenAPI routes. Authenticate Socket.IO handshakes
  with the same session and validate browser origins.
- Reuse the existing CSRF middleware for cookie-authenticated writes, requiring
  an exact same-origin match or an explicitly allowlisted origin, including for
  same-site sibling subdomains. A React route guard is a usability layer;
  server checks are the enforcement boundary.
- Web sessions use a 12-hour idle timeout and a 7-day absolute lifetime. Logout
  revokes the current session and disconnects its Socket.IO connections; expiry
  is checked on each handshake and protected request. An explicit password
  rotation revokes every session.
- The authentication service applies account-specific failed-login backoff,
  beginning after five consecutive failures at 60 seconds and doubling up to a
  15-minute maximum. A successful login resets the counter. Concurrent scrypt
  derivations are capped at four. This is a login-specific control, not a
  general route-throttling middleware.
- Remote login requires HTTPS. HTTP is allowed only for loopback development.
  Deployments behind a TLS-terminating proxy must opt into a specific trusted
  proxy configuration; the app does not trust arbitrary forwarded headers.
  A loopback peer with forwarding headers is treated as a proxy, not a direct
  local browser. The Vite development server proxies `/api` and `/socket.io`
  through the frontend origin so browser cookies remain same-origin.

### CLI login

- Preserve the existing Cloud command and add a separate local-instance command
  group, for example `promptfoo auth local login --host <url>`, plus `logout`
  and `whoami`.
- Prompt for the password without echo, exchange it with the instance auth API,
  and store the instance URL and opaque CLI session token in the user's Promptfoo
  config directory with owner-only file permissions. Never save the password.
- Before protected CLI command actions, check that the configured local session
  is still valid with the instance. Fail closed on expiry, revocation, or server
  unavailability and direct the user to log in again. Keep help/version and
  local-auth recovery commands available before authentication.
- Keep standalone local CLI usage unchanged unless a self-hosted auth instance
  is configured. Do not claim this protects direct library imports or a user
  who can modify the local CLI, environment, or database.
- CLI tokens use a separate audience and are accepted only by the CLI session
  validation endpoint, not by business APIs or Socket.IO. They have a 30-day
  absolute lifetime. Logout clears the token but retains the configured auth
  host/required marker, so protected commands remain blocked until login.
- Add a host-local `promptfoo auth local reset-password` recovery command. It
  requires direct access to the deployment host/database, writes a new hash,
  and revokes all sessions. It does not silently accept a changed bootstrap
  secret as a password reset.

### Scope boundary

The shared server auth service will protect Web UI APIs and Socket.IO in this
iteration. The CLI gate will protect CLI invocations configured against that
auth-enabled instance. The separate HTTP/stdio MCP server, direct
`promptfoo.evaluate()` library use, and the code-scan GitHub Action remain
separate entry points for a later phase; they must not be represented as covered
by this change.

## Acceptance criteria

- A fresh auth-required deployment provisions one owner from a secret, stores
  only a salted password hash, and refuses to start with missing/weak bootstrap
  credentials.
- Restarting against an initialized database does not create another owner or
  reset the password from changed environment values.
- Unauthenticated requests cannot read or mutate business APIs or open a
  Socket.IO session; local login, session bootstrap, health, and static login
  assets continue to work. Cloud configuration requires the local owner session
  when authentication is enabled.
- A valid owner can sign in, visit protected pages, use the UI API, and log out;
  invalid passwords receive a generic failure without account-detail leakage.
- Local CLI login, status, and logout work against the same instance. Protected
  CLI commands reject absent, expired, revoked, or unverifiable sessions.
- Existing Cloud API Key login semantics and local non-authenticated CLI
  evaluation keep their current behavior outside an auth-required instance.
- Docker/Helm deployment instructions explain secret provisioning and persistent
  database storage without documenting a default password.

## Approved implementation calls

- The proposed CLI model authenticates a CLI running on another machine against
  the deployed instance, while the command itself still executes locally. This
  does not make the deployed instance the CLI's execution host or data store.
- `PROMPTFOO_AUTH_REQUIRED` is the proposed deployment switch; standalone
  package usage remains unauthenticated unless configured with an auth-enabled
  instance. This avoids breaking local open-source eval workflows.
- A CLI token is stored as a local secret with restrictive file permissions.
  Users with access to the same OS account can read it; full CLI credential
  protection through an OS keychain is outside this iteration.
- The repository's `src/server/AGENTS.md` says not to add rate-limiting or
  request-throttling middleware to local server routes. The user approved an
  auth-specific lockout in the authentication service; no generic route
  middleware is added. Deployment ingress may add another layer of protection.
