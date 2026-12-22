# React / Vite / Vue SPAs

Format `[severity][verify] check`. "(inference)" marks items that are reasoned rather than sourced.

- [C][A/B] No secrets in client code: Vite inlines every `VITE_*` variable into the bundle, so only public values (publishable keys, public IDs) may use it; calls needing a secret go through a backend or edge function. The `VITE_` rule is standard Vite behavior (inference, docs not fetched). Same for `NEXT_PUBLIC_`.
- [C][A] Never enforce authn or authz only in the browser (client-side password compare, `localStorage` flags, hidden admin routes); the server or BaaS must enforce.
- [H][A/B] No `dangerouslySetInnerHTML`, `v-html` or `innerHTML` with untrusted data; if required, DOMPurify and no changes after sanitizing. Semgrep `p/react`.
- [H][A] Validate URL schemes before putting user data in `href`/`src` (`javascript:`); allowlist hosts for `window.open` and redirects.
- [H][A] Do not keep session IDs or access tokens in `localStorage`; prefer httpOnly cookies. supabase-js and the Firebase client default to browser storage, so strong CSP and XSS hygiene compensate (inference).
- [H][A] `postMessage`: explicit target origin (not `*`) and exact `event.origin` check on receive.
- [M][C] CSP deployed (nonce or hashes, no `unsafe-inline`/`unsafe-eval` in production), set at the host or CDN.
- [M][A] No published source maps unless intended; no debug flags or test credentials in the build.
