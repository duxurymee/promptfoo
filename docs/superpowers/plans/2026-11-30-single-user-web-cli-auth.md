# Single-user Web and CLI authentication implementation plan

**Date:** 2026-11-30
**Status:** Complete
**Goal:** Provision one deployment-owned user in the application database, require a password session for the Web UI and its business APIs, and add a local-instance CLI login gate while keeping CLI work local and preserving Promptfoo Cloud API-key login.
**Architecture:** Drizzle-backed owner and revocable session records; shared server authentication service; explicit local auth endpoints and default-deny protection for application APIs and Socket.IO; React session guard; Commander pre-action gate with a separate local-auth command group; deployment secrets initialize the owner idempotently.
**Tech Stack:** TypeScript, Express 5, Socket.IO, Drizzle/libSQL, SQLite, React 19, React Router, Commander, Vitest, Docker, Helm.
**Approved spec:** `docs/superpowers/specs/2026-11-30-single-user-web-cli-auth-design.md`

## Global constraints

- Implement only the approved Web UI, server API/session enforcement, Socket.IO, and CLI scope. Do not claim to cover HTTP/stdio MCP, direct library imports, or the separate GitHub Action.
- Preserve Promptfoo Cloud API-key semantics as a distinct capability, but require the local owner session for Cloud configuration pages and mutations when local auth is enabled. The local CLI login must not turn evals or other CLI work into remote jobs.
- With no configured local auth instance, preserve ordinary local CLI use. With local auth required, fail closed before protected CLI actions; keep help/version and `auth local` recovery actions available.
- Bootstrap exactly one user from deployment credentials. Never log credentials or tokens, store only a versioned salted password hash and hashes of random session tokens, and never silently replace an existing password when environment secrets change.
- Preserve authentication after owner initialization even when bootstrap variables disappear. Only the explicit `PROMPTFOO_AUTH_DISABLE` break-glass setting disables it.
- Enforce minimum password length 16, asynchronous `scrypt`, timing-safe password comparison, a maximum of four concurrent password derivations, web idle/absolute expiry of 12 hours/7 days, and CLI absolute expiry of 30 days.
- Implement the user-approved login-specific consecutive-failure lockout in the auth service: after five failures, 60 seconds; double on each subsequent lockout to a 15-minute cap; successful login resets it. Do not add generic route-throttling middleware.
- Require HTTPS for remote web/CLI login; permit HTTP only on loopback. Trust forwarded HTTPS headers only when an explicit trusted-proxy configuration is present. Retain CSRF protection for cookie-authenticated writes.
- Keep database state on Promptfoo's existing persistent data directory and Helm PVC. Do not put a password directly into Helm values or the Docker image.
- Follow repository instructions for the database migration generator, architecture layers, OpenAPI generation, formatting, and focused tests. Never touch the user's `~/.promptfoo/promptfoo.db` or clear caches.

## Review focus

- Verify every `/api/*` route is protected by default in auth-required mode, with only local bootstrap/auth endpoints public. Include top-level routes as well as mounted routers, and protect `/api/openapi.json` and Cloud configuration mutation.
- Verify static login assets and `/health` remain reachable before login; authenticated sockets reject missing, invalid, expired, CLI-audience, and untrusted-origin handshakes.
- Verify Cloud API-key configuration requires the local owner session in auth-required mode and cannot establish a local owner session or bypass local API authorization.
- Verify cookies and CLI tokens are audience-separated, only hashes are stored server-side, logout revokes sessions, and password reset revokes all sessions.
- Verify lockout state survives requests/restarts against persistent DB state and does not reveal whether a username exists.
- Verify Commander gates command actions before protected work begins while allowing only the intended recovery/help actions.
- Verify bootstrap failure is fail-closed for a fresh auth-required database, and changed bootstrap secrets do not reset an initialized owner.
- Verify Docker/Helm docs require secret references and persistent storage, with no documented default password.

## Task 1: Add auth persistence, cryptographic primitives, bootstrap, and lockout

**Files**

- Modify `src/database/tables.ts` with singleton owner and session tables. Persist username, password hash/version/salt/parameters, failed-attempt/lockout state, token hash, audience, creation/activity/expiry/revocation timestamps.
- Generate the next Drizzle migration and snapshot under `drizzle/` and `drizzle/meta/` using the repository migration workflow; inspect generated SQL before proceeding.
- Add `src/server/services/localAuthService.ts` for bootstrap, password hashing/verification, login, session issue/validation/revocation, lockout, and password reset.
- Add `test/server/services/localAuthService.test.ts` and update database test helpers only if needed.
- Update `src/envars.ts` only for environment declarations/validation needed by bootstrap and trusted-proxy configuration.

**Steps**

1. Write failing service tests for fresh bootstrap, idempotent bootstrap, missing/weak credentials, password change not applied on restart, correct/incorrect password, generic unknown-user failure, five-failure lockout schedule/cap/reset, concurrent scrypt cap, web idle/absolute expiry, CLI absolute expiry/audience separation, hashed-token persistence, logout revocation, and password reset revoking every session.
2. Add the schema and generated migration; test schema creation against an isolated in-memory/test database.
3. Implement versioned async `scrypt` hashing and timing-safe verification, random opaque token creation with SHA-256 token hashes, and DB-backed lockout/session operations.
4. Implement idempotent owner bootstrap from `PROMPTFOO_AUTH_INITIAL_USERNAME` plus `PROMPTFOO_AUTH_INITIAL_PASSWORD_FILE` (preferred) or `PROMPTFOO_AUTH_INITIAL_PASSWORD` (fallback), requiring a 16-character password on a fresh auth-required deployment.
5. Implement the four-derivation semaphore and DB-persisted exponential lockout; keep failure responses indistinguishable for absent and incorrect usernames.
6. Run focused service tests and migration/schema checks before connecting HTTP routes.

## Task 2: Add server auth endpoints and enforce APIs and Socket.IO

**Files**

- Add `src/contracts/api/localAuth.ts`; export it from `src/contracts/index.ts`.
- Add grouped request/response schemas to `src/types/api/server.ts` if required by existing server schema conventions.
- Add `src/server/routes/localAuth.ts` and `src/server/middleware/localAuth.ts`.
- Modify `src/server/server.ts` to initialize auth after migrations, mount the public auth routes before the `/api` authorization gate, protect all remaining API routes by default, and validate Socket.IO handshakes.
- Update `src/openapi/server.ts` and generated `site/static/openapi.json` for local web and CLI login/session/logout routes.
- Add `test/server/routes/localAuth.test.ts`; update `test/server/server.test.ts`, `test/server/engineIo.test.ts`, and `test/openapi/serverOpenApi.test.ts` where appropriate.

**Steps**

1. Add failing HTTP tests for login success/failure, generic error bodies, session status, logout/cookie clearing, CLI login/session/logout, audience isolation, unsafe-origin rejection, HTTPS/loopback rules, and lockout responses.
2. Add failing middleware tests proving unauthenticated requests are denied for representative top-level routes and each mounted router, including OpenAPI and Cloud configuration mutation, while health, static login assets, and required local auth bootstrap routes remain available.
3. Implement cookie and bearer-token parsing, session validation, CSRF/origin checks, Secure/SameSite/HttpOnly cookie options, explicit trusted-proxy handling, and endpoint-specific auth responses.
4. Apply a default-deny `/api` guard that skips only explicitly listed auth/compatibility endpoints. Do not make entire business route groups public.
5. Add Socket.IO handshake validation using only web-audience sessions; on web logout, revoke the current session and disconnect its sockets.
6. Regenerate OpenAPI using repository tooling and update smoke coverage.
7. Run focused route, server, Socket.IO, CSRF, and OpenAPI tests.

## Task 3: Provision auth in server startup and deployment configuration

**Files**

- Modify `src/server/index.ts` (or the actual startup owner discovered during implementation) so migrations complete before idempotent auth bootstrap and listening.
- Modify `Dockerfile` only if runtime configuration needs a documented default; never bake credential values into it.
- Modify `helm/chart/promptfoo/values.yaml` and `helm/chart/promptfoo/templates/deployment.yaml` to enable auth and reference an existing Kubernetes Secret via `secretKeyRef` for username/password.
- Modify `site/docs/usage/self-hosting.md` with Docker and Helm deployment steps, secret-file/env options, HTTPS/trusted-proxy setup, persistent storage, initial bootstrap behavior, and host-local password reset recovery.
- Add or update Helm template assertions/tests if a chart test convention exists; otherwise record `helm template` as a verification command.

**Steps**

1. Add tests around startup configuration: fresh auth-required DB without complete credentials fails before listening; a valid secret initializes the account; later restarts remain auth-enabled without bootstrap variables; `PROMPTFOO_AUTH_DISABLE` is an explicit bypass.
2. Wire initialization after migrations and before the server accepts traffic. Do not make default local development auth-required unless `PROMPTFOO_AUTH_REQUIRED` is set or an owner already exists.
3. Add chart settings that reference an existing Kubernetes Secret; do not add literal password values to `values.yaml`.
4. Document local loopback HTTP and remote HTTPS requirements and instruct operators to keep the existing PVC mounted.
5. Validate Helm rendering and focused startup tests.

## Task 4: Replace `/login` with local password login and retain Cloud login separately

**Files**

- Move the existing Cloud API-key UI from `src/app/src/pages/login.tsx` to `src/app/src/pages/cloud-login.tsx`; move/update `src/app/src/pages/login.test.tsx` to cover the Cloud page at its new route.
- Add local password login in `src/app/src/pages/login.tsx` and `src/app/src/pages/login.test.tsx`.
- Add `src/app/src/components/AuthGuard.tsx` and `src/app/src/components/AuthGuard.test.tsx`.
- Modify `src/app/src/routes.tsx`, `src/app/src/stores/userStore.ts`, `src/app/src/stores/userStore.test.ts`, `src/app/src/components/Navigation.tsx`, and `src/app/src/utils/api.ts` as needed for local session status, protected-page redirects, logout, and cookie requests.
- Update navigation/login links and redirection tests that currently assume Cloud login is `/login`.

**Steps**

1. Write failing page/store/guard tests for password login, generic login errors, safe internal redirect, authenticated session restoration, expired session redirect, logout, and Cloud login still available at `/cloud-login`.
2. Add a local auth state separate from Cloud account/API-key state so a Cloud email is never treated as a local authenticated session.
3. Guard all product routes, including cloud-login, while leaving the local login page renderable; preserve target path/query for post-login redirect and reject external/protocol-relative redirect values.
4. Implement the password form and local logout/session flow using `callApi()` only.
5. Run focused app tests for login, route guard, navigation, and the existing Cloud login behavior after local owner sign-in.

## Task 5: Add local-instance CLI login and command gate

**Files**

- Add `src/globalConfig/localAuth.ts` and `test/globalConfig/localAuth.test.ts` to store host, required marker, and opaque CLI token with owner-only permissions; never store the password.
- Modify `src/configTypes.ts` and `src/globalConfig/globalConfig.ts` so local auth tokens receive the same restrictive permissions as Cloud credentials.
- Add `src/commands/authLocal.ts` and `test/commands/authLocal.test.ts` for `promptfoo auth local login --host <url>`, `logout`, `whoami`, and host-local `reset-password`.
- Modify `src/commands/auth.ts` to register the local-auth group without changing Cloud auth command behavior.
- Modify `src/main.ts` and `test/main.test.ts` to apply a Commander `preAction` authentication gate before protected command actions.

**Steps**

1. Add failing tests for interactive hidden-password login, non-interactive error behavior, HTTPS/loopback URL validation, config mode `0600`, login/whoami/logout, reset-password session revocation, and no plaintext password persistence.
2. Add a `preAction` hook that checks only a configured local-instance session. Fail protected actions closed on expired, revoked, malformed, or unavailable server validation.
3. Exempt help/version and only `auth local` login/logout/whoami/reset-password recovery actions; gate all other actions, including existing CLI command groups, whenever local auth is configured.
4. Keep the host/required marker when logout removes the token so commands remain blocked until re-login. Do not store a token until remote login and server validation succeed.
5. Verify standalone CLI behavior is unchanged with no local auth marker, and Cloud CLI login remains unchanged in that mode.
6. Run focused auth, main hook, and global-config tests plus one harmless local CLI command in both configured and unconfigured modes.

## Task 6: Final integration review and verification

**Files**

- Review the complete diff, especially `src/server/server.ts`, `src/server/middleware/localAuth.ts`, `src/main.ts`, the Drizzle migration, `helm/chart/promptfoo/templates/deployment.yaml`, and the auth store/route guard.
- Update documentation/OpenAPI artifacts only as needed based on implementation discoveries.

**Steps**

1. Verify migration SQL and schema snapshots, including clean upgrade on a new test DB and idempotent startup on an initialized DB.
2. Run the focused service, route, Socket.IO origin, CSRF, frontend, CLI, OpenAPI, and deployment checks from the steps above.
3. Run formatter/linter and TypeScript checks relevant to touched workspaces.
4. Perform an integration check against a disposable config directory/database: bootstrap owner, reject unauthenticated API and socket access, log in on Web, log out, log in with CLI, and confirm a protected CLI action is gated but still executes locally after successful auth. Verify the Vite same-origin API and Socket.IO proxies in development.
5. Inspect the final diff for accidental secrets, public business endpoints, changes to existing Cloud login semantics, and claims that exceed the approved scope.

## Approval handoff

Review this plan against the approved design. Recommended execution method: Native, with the implementation kept in this isolated worktree. After approval, proceed task-by-task and report verification results; do not merge the feature branch unless separately requested.
