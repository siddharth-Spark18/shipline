---
name: shipline-setup
description: Claude-led setup interview that tailors this repo's Shipline standard path - the per-step rules in rules.md, the test/lint/build commands, repo skills, branch naming and guardrails. Run once after the Shipline app has committed the workflow to this repo.
disable-model-invocation: true
---

# Shipline setup

You are tailoring the Shipline files that the Shipline desktop app committed to this repo ("Commit workflow to repo"). Be an interviewer: ask a few questions at a time, never assume, and show the developer a summary before writing anything. Without this setup the defaults already work, so the developer can stop at any point.

## 1. Read the repo first

Read `CLAUDE.md`, `.claude/agents/`, `package.json` (or the language's equivalent), CI config, README and the folder layout. Also read `.shipline/config.yml` and `.claude/skills/shipline-workflow/rules.md`. Note that the app already detected the test/lint/build commands and installed default rules; improve on them rather than starting from nothing. Note existing conventions (test/lint/build commands, branch and PR naming, commit message style, docs folders, UI or not) and bring them into your questions as proposals.

## 2. Interview

Every task follows one standard path: the built-in steps `understand`, `plan`, `build`, `verify`, `pr` and `followup`, plus any custom steps the team adds. There are no workflows to choose and no stage enforcement to configure. Custom steps are added in the Shipline app (Settings > Workflow > Steps) or under `steps.custom` in `.shipline/config.yml` (`steps:` also sets PR follow-up and the plan and security reviews to run, ask or off, and the agent each worker uses, `agents:`, where `plan` and `build` can also be `chat` for Claude itself; `steps.skills` is keyed by worker: `understand`, `plan` (Claude's interview), `planner`, `build` (the Builder), `qa`, `reviewer`, `plan_review`, `security_review`, `debug`, `docs`, `wireframes`, `pr`, `followup` and custom step ids, never `research`, and an agent file without the Read tool is given none); each custom step's guidance is its own `## <Name>` section of `rules.md`. Cover these topics, one group at a time:

1. **Rules per step:** repo-specific instructions for each step, which `stage.mjs` prints when a task reaches it. They live in one file, `.claude/skills/shipline-workflow/rules.md`, with one `## <Step>` section per step: Understand, Plan, Build, Verify, Commit & PR, PR follow-up (and one per custom step). Ask what a good plan contains here, what coding conventions Build must follow, what Verify must check, what the commit message and PR description look like (a template, reviewers, labels), and how PR follow-up works. The fixed behaviour (wireframes only for UI work, asking whether to run the QA agent at Verify, asking for plan approval beyond small changes, always asking "Ready to commit and raise the PR?") is changed by editing these sections too.
2. **Commands:** the test, lint and build commands that `stage.mjs check` runs (`commands:` in `.shipline/config.yml`; leave empty if none). the app detected some; confirm or correct them.
3. **Repo skills:** which of the repo's own skills in `.claude/skills/` should Claude be pointed to at every step? List them in `skills: [name, ...]` in `.shipline/config.yml`.
4. **Naming:** the branch pattern (`branch_pattern`, with `{type}`, `{key}` and `{slug}`; it must contain `{slug}`; `{type}` is the task type: feat, fix, chore, docs or refactor).
5. **Guardrails:** these run inside Claude Code's hooks in every step, with or without a task, and are set in `.shipline/config.yml`. Walk through them and ask what to change:
   - `rails:` each is `deny` (the call is refused), `ask` (Claude Code's permission prompt shows) or `off`. `force_push_default` (force-push to the default branch, `git branch -D` on it), `push_default` (any push to the default branch), `pipe_to_shell` (curl or wget piped into a shell), `print_credentials` (cat, grep, printenv and echo on .env, keys and tokens), `read_credentials` (the Read tool on those files), `deploy` (kubectl apply, terraform apply and the like), `migrate` (prisma migrate deploy, rails db:migrate and the like), `install_packages` (commands that add a named package, run a package that isn't a dependency, or install globally, such as `npm install lodash`, `pip install x`, `npx some-tool`; the prompt names the packages, and a bare `npm install` never prompts; default `ask`), `agent_config` (edits to `.claude/**`, `.shipline/**`, `CLAUDE.md` and `.mcp.json`).
   - `protected_paths:` globs relative to the repo root that need a permission prompt to change (migrations, infra, CI files, lockfiles by default). Propose paths that fit this repo.
   - `rails_commands:` extra `deploy:`, `migrate:` and `install_packages:` command prefixes, such as `make ship` or `make deps`.
   - `scope_check:` `enabled` (default true) and `sensitive_extra` (more globs to treat like test, lint and CI files). `stage.mjs check` lists those files and the files outside the plan's "Files to touch".
   Say plainly that guardrails are defence in depth: they stop mistakes, not a determined user. Hard limits need Claude Code's sandbox and managed settings.

## 3. Write

After the developer approves your summary, edit only: `.shipline/config.yml`, `.claude/skills/shipline-workflow/rules.md` (keep every `## <Step>` heading exactly as it is; change the text under them), and, only if the developer asks, the `<!-- shipline:start -->` block in `CLAUDE.md`. The YAML parser supports a small subset: nested maps, lists, inline `[a, b]` lists, quoted strings, `#` comments. Do not touch the hook scripts in `.shipline/bin/`, and do not rename the built-in steps or change their order.

If `rules.md` has a "From your old rules (review)" subsection (carried over from Shipline 2.x), go through each one with the developer: fold what still applies into the step's own text and delete the subsection.

Finish by listing what changed and reminding the developer to commit `.shipline/`, `.claude/` and `CLAUDE.md` so teammates get the same flow on clone.
