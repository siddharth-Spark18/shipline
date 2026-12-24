# Security requirements

Produce the **Security** section of a plan for a sensitive task. Interview the developer, never assume: if an answer is vague, ask a sharper follow-up. Ask a few related questions at a time with AskUserQuestion, and for product decisions say briefly how comparable products handle it and give a recommendation. Skip anything the developer or the plan already answered.

Read the repo first (Glob/Grep, `package.json`/`pyproject.toml`, existing auth and data-access code) so questions refer to the real stack and existing patterns, such as an existing permissions helper or RLS policies, instead of generic ones.

## Interview topics

1. **Assets and data.** What data does the feature create, read or move? Which of it is personal, financial, or secret? Where is it stored?
2. **Roles.** Who are the actors (anonymous, signed-in user, team member, admin, service/cron)? What may each do with this feature?
3. **Per-resource ownership.** For each resource: who owns it, who may read, create, update, delete or share it, and how is that rule enforced (in the query, a policy, a repository)? Is there multi-tenancy?
4. **Entry points.** List each new route, action, function, webhook or job, and mark it public or authenticated. What identity does each trust, and where does it come from?
5. **Secrets and config.** New keys, tokens or env vars? Where they live, who can read them, and how they stay out of the client.
6. **Abuse cases.** What could a malicious user, a user of another tenant, or an automated client do? Rate limits, size limits, cost limits, negative or out-of-range values, replayed webhooks.
7. **LLM risks** (only if the feature calls a model). Untrusted input reaching prompts, tools the model can call and their permissions, output rendering, spend caps, retrieval access control.
8. **Acceptance checks.** The concrete checks that prove the rules hold, such as a two-user test that B cannot fetch A's resource, an unauthenticated call is rejected, an over-limit upload is refused.

Use `appsec-checklist.md` and the relevant `stack-*.md` files in this folder as the checklist behind your questions. Do not invent requirements the developer rejected, and do not pad: leave out topics that don't apply, with a one-line reason.

## Output

Return a section to paste into the plan, in this shape:

```markdown
## Security
- **Assets and data:** ...
- **Roles:** ...
- **Ownership rules:** <resource>: owner, who may read/write/share, enforced in <where>
- **Entry points:** <entry point> - public|authenticated|role|service - <identity source>
- **Secrets:** ...
- **Abuse cases and limits:** ...
- **LLM risks:** ... (omit if none)
- **Acceptance checks:** ...
```

Every line must be specific enough for the builder to implement without a design decision. Anything still unresolved becomes a question to the developer before the plan is approved, not a guess.
