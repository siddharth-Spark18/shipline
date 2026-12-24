# Security rules (apply to all code you write or change)

Stack-neutral invariants. Per-stack checks live in the `stack-*.md` files next to this one; the files for the stacks detected in this repo are named at session start. When unsure in the main conversation, stop and ask the developer. A subagent (the builder, the reviewer) can't ask: it picks the safer option, notes it as an assumption in its final report, and never silently drops a control.

- AuthZ: deny by default. List every entry point (route, Server Action, RPC, GraphQL resolver, WebSocket, edge/cloud function, queue consumer, cron, BaaS table/rule/bucket) and state who may call it. Check the role on each one, server-side, and constrain every lookup by ID to the owner/tenant.
- Server-side only: authentication and authorization are enforced on the server or data layer, never only in the browser or in one layer (a middleware/proxy is never the sole check).
- Identity and tenant come from the verified session, never from the request body, URL or arguments.
- Secrets: never hardcode, log or commit them. Nothing secret in client-reachable code (`NEXT_PUBLIC_`, `VITE_`, bundles, mobile apps). No fallback literal such as `process.env.X || 'secret'`; fail startup without required secrets.
- Input: validate every external input at the boundary, server-side, with a schema; allowlist over denylist. Never pass `req.body` straight into a model/ORM write.
- Output: return explicit DTOs/selected fields, not whole ORM rows (no hashes, tokens, internal flags).
- Injection: parameterized queries or ORM builders only. Map dynamic identifiers to a fixed allowlist. No `eval`, no shell with user input.
- CORS: explicit origin allowlist; never `*` with credentials; never reflect `Origin`.
- Abuse: rate-limit login, signup, reset, OTP and expensive or LLM-backed routes, and confirm the limiter is actually mounted.
- Wired in: a control that is defined but not attached (limiter, auth middleware, policy, validation) counts as missing.
- Webhooks: verify the provider signature on the raw body before processing; dedupe by event ID.
- Business logic: enforce bounds and state transitions server-side (no negative quantities, client-sent prices/scores/balances ignored).
- Errors: fail closed; generic messages to clients, no stack traces or internals.
- Auth: use the framework or IdP auth; do not hand-roll sessions, JWT verification or password reset. Verify JWT signature, algorithm (explicit allowlist), exp, aud, iss.
- Dependencies: verify a package exists before adding it; commit the lockfile.
- Finish: for changes touching auth, data access, uploads, payments or dependencies, list residual security risks in the summary.
