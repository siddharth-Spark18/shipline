# Supabase (RLS, keys, Storage, Edge Functions)

Format `[severity][verify] check`. Lint numbers and severities can change; run `supabase db advisors --help`. "(inference)" marks items that are reasoned rather than sourced.

- [C][B] Every table in an exposed schema has RLS enabled. Lint 0013 `rls_disabled_in_public`, 0023 sensitive columns exposed. Advisors inspect the live schema, so also run them on migrations in CI.
- [C][A/B] Policies use `to authenticated`/an explicit role and scope rows to `(select auth.uid())`; no `using (true)` except deliberately public data; no `or auth.uid() is null`. Lint 0024 catches always-true.
- [C][A/B] Authorization never reads `user_metadata` (user-editable); use `app_metadata` or a server-managed roles table. Lint 0015.
- [C][A] INSERT/UPDATE policies use `with check`, not only `using`, so users cannot write rows owned by others or reassign `user_id`. Unverified (inferred from RLS semantics).
- [H][B] Views in exposed schemas are `security_invoker = true` (Postgres 15+) or not exposed; views bypass RLS by default. Lint 0010 (severity differs by source), 0016/0017.
- [H][B] `SECURITY DEFINER` functions are not in an exposed schema, set `search_path = ''`, and are not executable by `anon`/`authenticated` unless intended. Lints 0011, 0028/0029, 0031/0032.
- [C][A/B] Only the publishable (or legacy anon) key appears in client code and bundles; `sb_secret_`/`service_role` keys only in server code and Edge Functions. A leaked secret key must be rotated (the browser 401 is a guardrail, not a boundary).
- [H][A] Server code using the secret key (bypasses RLS) filters by the verified caller's ID itself; when acting for a user, use a client with the user's token.
- [H][A/B] Storage: private buckets by default; policies on `storage.objects` scoped by folder = `auth.uid()`; no bucket-wide INSERT policy combined with per-user read policies; avoid public buckets for user data. Lint 0025.
- [H][A] Edge Functions: keep `verify_jwt` on for user-facing functions; any function with `verify_jwt=false` must authenticate the caller itself (webhooks: verify the provider signature).
- [H][C] Anonymous sign-ins share the `authenticated` role, so `to authenticated` policies admit them. Lint 0012.
- [M][C] Reduce API surface: disable the Data API if only server-side DB access is used, or expose a custom schema; limit pg_graphql introspection (lints 0026/0027).
- [H][C] Probe as anon with only the publishable key: `select` every table via REST; expect empty or denied except intentional public tables.
