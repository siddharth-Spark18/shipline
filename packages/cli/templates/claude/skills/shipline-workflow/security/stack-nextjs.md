# Next.js (App Router), Auth.js, Prisma

Format `[severity][verify] check`. Severity C/H/M; verify A = read code, B = tool, C = running app only. "(inference)" marks items that are reasoned rather than sourced.

## Next.js
- [C][B] Run a patched Next.js: React2Shell fixes (15.0.5, 15.1.9, 15.2.6, 15.3.6, 15.4.8, 15.5.7, 16.0.7 or later) and CVE-2025-29927 fixes (15.2.3, 14.2.25, 13.5.9, 12.3.5, self-hosted). Version ranges vary by source; confirm. Tool: osv-scanner, npm audit.
- [C][A] `middleware.ts`/`proxy.ts` is never the only auth layer: re-check authn and authz in every route handler, Server Action and data-access function.
- [C][A] Every `'use server'` action authenticates inside the action, derives identity from the session (never arguments) and checks ownership of the target object. Actions are reachable by direct POST. No ready Semgrep rule: grep `'use server'` files and confirm each exported function calls `auth()`/the DAL before DB access.
- [H][A] Validate Server Action and route-handler inputs with a schema (zod or equivalent); params, searchParams, headers and formData are untrusted.
- [H][A] Use a Data Access Layer with `import 'server-only'` that authorizes and returns minimal DTOs; only it reads secret env vars and the DB client.
- [H][A] Server Action return values reach the client: return only needed fields.
- [C][A/B] Only non-secret values use `NEXT_PUBLIC_`; check the built bundle and RSC payload.
- [H][A] Classify each route handler as public/authenticated/service/webhook; verify webhook signatures; add abuse controls to public handlers.
- [H][A] Do not cache personalized responses in shared caches; include the verified user/tenant in cache keys.
- [M][A] Fully specify `images.remotePatterns`; keep `productionBrowserSourceMaps` off; no `unsafe-eval` in production CSP.
- [M][A] Limit `serverActions.allowedOrigins` to trusted hosts; behind a proxy only trusted infrastructure sets Host/X-Forwarded-Host.
- [M][A] Rate-limit expensive actions (email, DB writes).

## Auth.js / next-auth
- [H][B] Keep Auth.js current (advisories cite @auth/core 0.41.3, next-auth 4.24.15 / 5.0.0-beta.32, nodemailer 7.0.7).
- [H][A] Enable PKCE and state on every OAuth provider.
- [H][A] Do not auto-link accounts on matching email unless the provider email and the local account are both verified.
- [H][A] Authorization uses roles added server-side in `jwt`/`session` callbacks from the DB, not client values; `session` returns only needed fields. (inference)
- [M][A] If the email provider is used, set a custom `normalizeIdentifier`.
- [M][C] `AUTH_SECRET` is random, 32+ bytes, per environment; `trustHost`/`AUTH_URL` correct behind proxies. (inference)

## Prisma
- [C][A/B] No `$queryRawUnsafe`/`$executeRawUnsafe` or `Prisma.raw()` with user input; dynamic identifiers from a hardcoded allowlist. Grep `Unsafe(` and `Prisma.raw(`.
- [H][A] `create`/`update` use an explicit `data: {...}` from validated fields, never `data: req.body`; `where` includes the owner (`id` + `userId`, or `updateMany`).
- [H][A] `select` explicit columns or map to a DTO; do not return `passwordHash` and similar.
- [M][A] Cap `take` on list endpoints.
