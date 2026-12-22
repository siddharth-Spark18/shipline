# FastAPI, SQLAlchemy, Pydantic, Celery

Format `[severity][verify] check`. "(inference)" marks items that are reasoned rather than sourced.

- [C][A] Authentication is a dependency at router or app level (`APIRouter(dependencies=[Depends(get_current_user)])`), not per-route opt-in; every route has it or is on an explicit public allowlist. Deny-by-default is an inference.
- [C][A] Per-object authorization in the handler or dependency: filter by `current_user.id`/tenant (`.where(Model.owner_id == user.id)`); return 404, not 403, for others' IDs. (inference)
- [H][A] Set `response_model=` (or a return type) on every route returning user data, with an output model that omits hashes and internal fields; never return ORM objects directly.
- [H][A] Input models list only writable fields (`extra='forbid'` is an addition); no `Model(**request.dict())` onto ORM objects with privileged columns such as `is_admin`.
- [H][A/B] Disable `/docs`, `/redoc`, `/openapi.json` in production (`docs_url=None, redoc_url=None, openapi_url=None`) or put them behind auth; hiding is not a security measure.
- [H][A/B] CORS: explicit `allow_origins`; no wildcards with `allow_credentials=True`; no permissive `allow_origin_regex`. Semgrep `p/fastapi` is one rule (wildcard CORS).
- [C][A/B] SQLAlchemy: bound parameters (`text(...).bindparams`, ORM expressions); no f-strings in `text()`/`execute()`; dynamic order/column from an allowlist.
- [H][A/B] JWT (python-jose/PyJWT): explicit `algorithms=[...]`, verify `exp`, `aud`, `iss`; secret from env, long and random; no unverified decode. Semgrep `p/jwt`.
- [H][A] Passwords: argon2id or bcrypt via a maintained library.
- [H][A] Rate limit auth, reset, OTP and LLM-backed routes (slowapi or a gateway); enforce upload size limits at the proxy/ASGI level (inference).
- [C][A/B] Celery: `accept_content=['json']`, JSON serializer, never pickle with untrusted clients; broker not internet-exposed, with auth and TLS (`broker_use_ssl`); minimal worker privileges.
- [H][A] Celery tasks taking object IDs re-check authorization (or are enqueued only after it); do not trust user-supplied task names or arguments. (inference)
- [M][A] Pydantic bounds (max length, `ge`/`le`, regex) to block negative quantities and oversized payloads.
