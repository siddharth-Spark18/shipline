# Express, jsonwebtoken, Sequelize

Format `[severity][verify] check`. "(inference)" marks items that are reasoned rather than sourced.

- [C][A/B] `jwt.verify(token, key, { algorithms: ['HS256'] })` with an explicit allowlist plus `audience`/`issuer`; never `jwt.decode` for auth. jsonwebtoken <9.0.0 accepted `none` when `algorithms` was omitted. Tool: Semgrep `p/jwt`, `p/expressjs`.
- [C][A/B] JWT secret is random, from env, >= 256 bits for HS256; no fallback literal like `process.env.JWT_SECRET || 'secret'`; app fails to start without it. A `||` fallback may need a custom Semgrep rule (unverified).
- [H][A] Short access-token `exp`; refresh rotation and a revocation path; logout and password change invalidate.
- [H][A] Prefer httpOnly+Secure+SameSite cookies over `localStorage`; non-default cookie name, correct `trust proxy`, a real session store (not MemoryStore) in production.
- [H][A] `helmet()` on, `x-powered-by` off; error handler registered last returning generic messages.
- [H][A] CORS: explicit origin allowlist; never `*` with credentials; never reflect `Origin`. (inference)
- [H][A] Auth middleware is applied at router level to every router, including WebSocket upgrade and Socket.IO handshake, with a deny-by-default catch; each handler checks ownership by `req.user.id`.
- [H][A/B] Login/signup/reset/OTP are rate limited per IP and per username, and the limiter is mounted (defined-but-never-attached was found in every DryRun codebase).
- [H][A] Set body size limits on `express.json()`/`urlencoded`/multer; validate redirect targets against an allowlist. (body limits: inference)
- [C][A/B] Sequelize raw queries use `replacements` or `bind`; never template user input into `sequelize.query`, `Op` or `literal`; identifiers from an allowlist.
- [H][A] No `req.body` straight into `Model.create/update`; use an explicit field allowlist.
- [H][A] Keep Express on a maintained major; `npm audit` in CI.
- [M][C] TLS at the edge, HSTS.
