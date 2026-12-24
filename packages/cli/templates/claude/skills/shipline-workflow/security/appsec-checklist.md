# App security must-check list

Supplements the always-on `core.md` in this folder (authz, IDOR, secrets, input/output, injection, CORS, rate limits, webhooks, business logic, JWT, dependencies), which you must also apply. Each item here: confirm it in code, with file:line, before calling work done.

1. **Entry-point inventory.** Write down every route, Server Action, RPC, resolver, WebSocket handler, edge/cloud function, queue consumer, cron job and BaaS table/rule/bucket in scope, and who may call each (public / user / role / service).
2. **Open data layers.** Supabase: RLS on for every exposed table, policies scoped to `auth.uid()`, no `user_metadata` in authz. Firebase: no `if true`, no `auth != null`-only rules for user data.
3. **Sessions and cookies.** httpOnly+Secure+SameSite cookies over `localStorage`; OAuth state/PKCE on; no auto-linking of unverified accounts.
4. **XSS and untrusted output.** No `dangerouslySetInnerHTML`/`v-html`/`innerHTML` with untrusted data, including model output; validate URL schemes in `href`/`src`.
5. **Uploads and storage.** Private buckets by default; server-generated object keys; authorize before issuing a presigned URL; short expiry; size and type limits; authz on download.
6. **LLM features.** Per-user cost and rate limits; tool calls re-check the end user's authorization in code; treat model output and retrieved content as untrusted.

## Then

- Apply the matching `stack-*.md` file in this folder for each stack in the repo (nextjs, express, fastapi, supabase, firebase, spa, aws-s3, llm).
- A control that is defined but not attached counts as missing: trace it from definition to the route that should use it.
- If the plan has a **Security** section, implement every item in it.
- Note anything you could not confirm from code (deployed config, running-app behavior) as a residual risk in your summary.
