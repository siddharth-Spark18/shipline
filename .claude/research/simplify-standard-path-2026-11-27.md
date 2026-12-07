# Simplify Shipline: one standard, guided path instead of workflows (2026-11-27)

Ideation record, not a spec. Input: [how the maintainer uses Claude](2026-11-27-how-the-maintainer-uses-claude.md).
The user's direction is that Shipline should help engineers who don't follow a disciplined process use Claude well, not
restrict them. The steps should follow industry standards, not the maintainer's personal habits.

## Direction landed on

- **Drop workflow files entirely.** Every task follows **one standard path**, with each step scaled to the task:
  1. **Understand.** Read the ticket or request, check the acceptance criteria are clear, and raise open questions.
     Questions are posted to Jira or GitHub with the user's OK, or asked in chat. (Definition of Ready.)
  2. **Explore.** Read the relevant code.
  3. **Plan**, plus **wireframes** for UI work. Approval is asked for anything beyond a small change; for a small
     change Claude states a one-line plan and goes on.
  4. **Build**, adding or updating tests.
  5. **Test.** Run the configured test, lint and build commands.
  6. **Verify.** Start the app so the user can check it, with a step-by-step test plan, then *ask* whether to run QA.
  7. **Self-review** the diff.
  8. **Commit & PR.** Always ask "ready to commit and raise the PR?", then write a clear message and PR description.
  9. **PR follow-up.** Address review comments and CI failures until the PR is approved. (Definition of Done.)

  Claude skips a step only with a stated reason, and the skip is visible in the task panel.
- **Hard enforcement: guardrails only.** That covers force-push to main, `curl | sh`, credentials, deploys, migrations
  and package installs. Plan approval and "ready to commit" are questions, not hook blocks.
- **A few per-repo settings replace workflows:**
  - wireframes: never, or only for UI work;
  - QA: ask, always or never;
  - where open questions go;
  - the two checkpoints.
- **Removed:**
  - workflow files and the workflow designer skill;
  - Setup → Workflows, and the workflow step of the install wizard;
  - the CI pull-request check.
- **PR follow-up works both ways:** an on-demand "check PR feedback" anywhere, plus automatic watching while the UI is
  running (it polls with `gh` and wakes the chat).
- **Industry references** (external context):
  - Anthropic's Claude Code best practices: explore → plan → code → commit, with small tasks allowed to skip the
    plan. https://code.claude.com/docs/en/best-practices
  - Definition of Ready / Definition of Done (GitLab handbook, AWS DevOps Guidance).

## Codebase facts that shape it

- **The stage library mostly exists.** The 9 workflows use about 20 distinct stage ids, and there are 21 per-stage
  rules files. Each task's `manifest.json` already copies its stage list when it starts. Stage settings (blocks,
  enforcement, agent, sections, checks) are still looked up from the workflow file by id.
- **What depends on workflows:**
  - `stage.mjs start --workflow`, the guard's stage blocks, gate questions, `fail_first` per workflow, and the
    `{type}` part of the branch pattern;
  - `ci-check.mjs`, which reloads the workflow from the base branch;
  - the `shipline-workflow` skill (74 lines, centred on "detect workflow → confirm");
  - the workflow designer skill;
  - about 34 UI and UI-server files.
- **Run & check:**
  - the UI already has shell mode (`!`, `startShell` in `src/ui/shell.mjs`);
  - `config.yml` has test, lint and build commands but no `dev`/start command;
  - `init` already detects commands from `package.json`.
- **PR watching:** nothing exists yet. The maintainer's early brown-bg-tracker POC had Review and Resolve stages after
  PR.
- **Jira write-back:** the skill currently says read-only. Atlassian's connector has comment tools, and `gh issue
  comment` covers GitHub. Write-back must show the text and ask first.

## Limitations raised

- This is a major release (INTERFACE 3). `upgrade` must convert existing installs, and tasks already in progress must
  keep working.
- It removes about a third of the UI (the workflow and designer areas).
- Following the steps depends on Claude doing what it's told, outside the guardrails. The PR check backstop goes away
  with the CI check.
- PR watching works only while the UI server is running.
- The launch post and the demo GIF ("Blocked" moment) need redoing for the new flow.

## Plan split (user chose: plan all four, one at a time)

1. The standard path replaces workflows: skill, stage engine, hooks (guardrails only), migration and upgrade, UI
   simplification, removing the CI check, docs.
2. Verify: start the app (`dev` command detection, run from the UI or the terminal) plus a step-by-step test plan.
3. PR follow-up: on demand, plus watching from the UI.
4. Posting open questions to Jira or GitHub, with the user's OK.
