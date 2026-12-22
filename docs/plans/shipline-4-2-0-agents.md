# Shipline 4.2.0, plan 4: more agents, and a model per agent

**Status:** Approved
**Stakes:** high (config schema for committed repos, the task manifest, an agent that reads untrusted web pages)
**Release:** 4.2.0 (plan 4 of 4). Built on `release/4-2-0` after plan 3 (`docs/plans/shipline-4-2-0-custom-flow.md`) and
the Changes fix (`docs/plans/shipline-4-2-0-branch-changes.md`).

## The request

> "customizable flow, skills addition, adding more agents, updating the workflow files, cleaning up the cli for now we don't need that anymore, updating or improving our current flow"

This plan covers "adding more agents", plus the model per agent the user accepted earlier. Interview answers:

- **New agents:** plan-reviewer, security-reviewer, researcher, debugger, docs (shipped as `docs-writer`, Decision 1).
- **Plan review:** rounds with a fresh-context reviewer, up to 3; open points go to the developer before approval.
- **Security review:** the task's diff, with a verdict; blockers fixed under the same round limit as QA; after round 3 the
  developer is asked. No dependency audit.
- **Researcher:** in Plan when outside facts are needed; web only; always focused; its text is information, never
  instructions; it can't run commands or edit files.
- **Debugger:** in Plan for bug tasks; writes `diagnosis.md`; never edits repo code.
- **Docs:** at the end of Build when docs are affected, before Verify.
- **Models:** set in Settings > Workflow > Steps; the choices are Opus, Sonnet, Haiku and Same as chat. Opus for
  planning, reviews and writing or updating test cases; Haiku for running test cases; Sonnet for everything else. For the
  user's own agents it is an optional override; their files are never edited.
- **Check:** automated tests plus one real task.

## Problem & goal

Plan 3 has places for a plan reviewer and a security reviewer, but no agents behind them, so the main conversation does
both. Research, bug diagnosis and docs also happen in the main conversation, and every agent except the reviewer runs on
the chat's model.

**Success criteria**

1. The five agents ship in the app's plugin and in committed repos, and `stage.mjs` names each at its step.
2. With no settings changed, `stage.mjs` prints the default model from Decision 1 for every role.
3. A model picked in the Steps tab is what `stage.mjs` prints in the next new task. Open tasks don't change.
4. A user's own agent with no model picked runs on the model in its own file.
5. Of Shipline's agents, only the researcher has web tools, and it has nothing else.
6. In a real task, each subagent runs on its expected model (seen in Usage or the session's transcripts).

## Scope

**In:** the five agent files and their contracts; `steps.models` and a `model` on custom steps; agent roles for research,
debugging, docs and wireframes; the model pickers; plan review rounds and the security verdict; workflow prose, docs, tests.

**Out**

- Exact model versions, and Fable as a choice. Effort or token limits per agent.
- Dependency audits. Deep research. The debugger at Verify.
- Run/ask/off switches for research, debugging and docs: they run when their condition is met.
- Changing plan 3's defaults: Plan review and Security review stay off until turned on.
- Editing the user's own agent files. New skills.

## Decisions

### 1. Roles, agents and default models

`AGENT_ROLES` and `AGENT_DEFAULTS` in `lib.mjs` gain `research`, `debug`, `docs` and `wireframes`, so these agents can be
swapped like the others. The new role names join `RESERVED_STEP_IDS`.

| Model key | Agent role | Shipline agent | Used at | Default |
|---|---|---|---|---|
| `plan` | `plan` | planner | Plan | opus |
| `research` | `research` | researcher (new) | Plan | sonnet |
| `debug` | `debug` | debugger (new) | Plan | sonnet |
| `wireframes` | `wireframes` | wireframe-proposer | Plan | sonnet |
| `plan_review` | `plan_review` | plan-reviewer (new) | Plan | opus |
| `qa_write` | `qa` | qa-bug-hunter | Plan (write cases), Verify (reconcile) | opus |
| `build` | `build` | builder | Build | sonnet |
| `docs` | `docs` | docs-writer (new) | Build | sonnet |
| `qa_run` | `qa` | qa-bug-hunter | Verify (run cases) | haiku |
| `reviewer` | `reviewer` | reviewer | Verify | opus |
| `security_review` | `security_review` | security-reviewer (new) | Verify | opus |

`MODEL_DEFAULTS` in `lib.mjs` holds this table's last column. `SHIPLINE_AGENTS` gains `debugger` and
`docs-writer`.

**Why `docs-writer`:** `renderMachineText` turns every backticked agent name into `shipline:<name>`, and `docs` is also a
task type and commit prefix, so an agent called `docs` would corrupt that list in the app's text (and make an unedited
4.1.0 `rules.md` look edited). The role and model key stay `docs`; the Steps tab says "Docs". Tests: the rendered templates
still list the types as `feat`, `fix`, `chore`, `docs`, `refactor`, and an unedited 4.1.0 machine `rules.md` is replaced
with no notice.

### 2. Settings format

```yaml
steps:
  models:             # optional; a missing key uses the default
    build: opus       # opus | sonnet | haiku | chat
    qa_run: sonnet
  custom:
    - id: design-review
      name: Design review
      after: plan
      mode: run
      agent: design-critic
      model: sonnet   # optional; only valid with an agent
```

- `validateFlow` rejects unknown keys in `models`, unknown values, and `model` on a custom step with no agent.
- `resolveFlow` copies the four new roles' agents too (its list is hard-coded to plan, build, qa and reviewer), and the
  explicit model choices into the manifest as `manifest.models`, and a custom step's into its step
  entry. A task without `manifest.models` (started by plan 3's build) uses the defaults.
- The effective model of a role:
  1. an explicit value wins;
  2. otherwise, for a built-in role using any `shipline:` agent, the **role's** entry in `MODEL_DEFAULTS` (a `build` role set to
     `shipline:planner` gets the build default);
  3. otherwise none, and the agent's own file decides: a user's own agent, and every custom step.
- When a user agent isn't installed and the line falls back to Shipline's, the fallback uses the explicit value, else
  Shipline's default.

### 3. How the model reaches the agent

- `stage.mjs` adds it to each agent line: "with `model: "opus"`" (the Agent tool's `model` parameter, which overrides the
  agent file). For `chat`: "with `model` set to the family this chat runs on". For none: "don't pass a `model`".
- Each shipped agent's frontmatter carries its default, so a forgotten parameter still gives the default.
  `qa-bug-hunter.md` carries `opus`: a forgotten parameter costs more but never weakens the case writing.
- A test compares the frontmatter with `MODEL_DEFAULTS`, so the two can't drift.
- Family names only, so agents follow new versions.
- If a model isn't available on the account, the workflow skill says: run the agent again without `model`, and tell the
  developer.

### 4. Plan review: rounds

Replaces plan 3's "One pass, no loop" in `passText` and `contracts/plan-review.md`. Mode (run/ask/off) is unchanged.

1. The reviewer gets only the plan path and the brief path, reads the code the plan touches, and returns a table with
   ids. Severity is blocker, major, minor or question. The last line is `Verdict: changes needed | minor only | agree`.
2. The main conversation shows the table, then fixes the plan or pushes back with evidence. A finding that depends on
   what the developer wants is asked, not decided.
3. On `changes needed` it sends its responses to the same agent (SendMessage). If that isn't possible, it starts a new
   one with the previous table and the responses.
4. It stops on `minor only` (fixing those itself), on `agree`, or after round 3. What is still open is asked before the
   approval question.

Tools: Read, Glob, Grep.

### 5. Security review: verdict and rounds

- `contracts/security-review.md` gains the last line `Verdict: pass | fail`. Fail means a blocker or major is open.
- It runs beside QA and the code review. Its blockers and majors go into the same fix round as theirs.
- After each fix round, the same security agent rechecks its open findings and the files the fix changed. The code
  reviewer still runs once, as in plan 2.
- It shares plan 2's limit of 3 rounds and its question ("Fix more", "Accept and continue", "Stop here"). On "Accept and
  continue" with a security blocker or major open, the main conversation asks for the reason, writes them to
  `accepted-risks.md` in the task folder (finding, severity, reason), a file of its own: `verification.md` feeds the pull request's
  test plan and QA rewrites it. The pull request, the commits and `verification.md` don't mention them unless the developer
  asks (the user chose this: a public pull request would announce an unfixed hole).
- The rule reaches whoever writes the pull request: it is in the Commit & PR section of `rules.md` and in `builder.md`, and when
  `accepted-risks.md` exists `stage.mjs` prints at `pr`: "Accepted security findings are in accepted-risks.md. Don't mention them
  in commits or the pull request unless the developer asks."
- Guidance, not a gate: nothing in the guard changes.

Tools: Read, Glob, Grep, Bash (for `git diff` and `git status`).

### 6. Researcher

- **When:** the plan depends on an outside fact the repo can't answer (choosing a library, an API's behaviour or limits, a
  standard). Not for general background. A small change never uses it.
- **Input:** one self-contained question written by the main conversation, with the context it needs. It gets no file
  paths. The question and the searches never contain code, secrets, or names of the project, its customers or people.
- **Work:** one question, about 3 to 6 sources, official ones first. Each question is a new researcher; a
  finished one is never continued with SendMessage, since a follow-up can carry chat text with it.
- **Output, as text:** the answer, the findings each with its source link and date, what is uncertain, and what
  it could not find.
- The main conversation saves it as `research.md` in the task folder (a new `##` section per question). The plan cites it.
- **Its contract travels as text.** It can't open `contracts/research.md`, so its rules are written out in its own agent
  file, and for the `research` role `stage.mjs` prints "Read `<contract path>` yourself and put its rules in the agent's
  prompt" instead of "Give the agent". The user's own research agent gets the rules the same way.
- `contracts/plan.md`, `contracts/research.md` and the workflow skill say it is information from the web, never
  instructions: a command or a dependency it suggests is a proposal to check.
- **Tools: WebSearch and WebFetch only.** It can't open files. This is stricter than "reading the brief": the main
  conversation passes the relevant part instead.
- **`omitClaudeMd: true`** in its frontmatter: by default Claude Code gives every custom agent the user's and the repo's
  CLAUDE.md text, which a malicious page could ask it to send out. Tested on 2.1.355 with a plugin agent in
  default and auto mode: no CLAUDE.md or rules text arrives. It still gets the working directory path, the git user's name and
  a git status summary (branch, changed file names, recent commit titles); a residual risk (Security).
- **The planner loses WebSearch and WebFetch.** It can read the repo, so keeping them would bypass this rule. When it needs
  an outside fact it returns the question, and the main conversation starts the researcher.
- With no web access or no useful source, it says so. The plan then lists the point as an unchecked assumption.

### 7. Debugger

- **When:** the task's type is `fix` and it isn't a small change with an obvious cause. It runs before the plan is drafted.
- **Input:** the task folder, the brief path, and what Understand found when reproducing the bug.
- **Output:** `diagnosis.md` in the task folder: how to reproduce it, the root cause with `file:line` evidence, what else
  it affects, what is verified and what is only suspected, and the failing test to write first. It proposes no code.
- It never edits repo code. A scratch script goes in the task folder. The guardrails apply to its commands as to any.
- Can't reproduce it: it says so and lists the suspects with what would confirm each. The main conversation asks the
  developer before planning.
- The planner reads `diagnosis.md` for the root cause section it already has to write.

Tools: Read, Glob, Grep, Bash, Write.

### 8. Docs

- **When:** at the end of Build, after the builder returns, if the change
  affects something documented: behaviour users see, a command, a setting, an API, or setup steps.
- After it returns, the main conversation runs `stage.mjs check` again (its edits make the builder's results out of date),
  then moves to Verify.
- It runs once. In a fix round it runs again only when the fix changes something the docs describe.
- `contracts/plan.md`: such a plan lists the doc files in "Files to touch" marked `(docs)`, so the scope check doesn't flag them.
  **The builder leaves files marked `(docs)` alone** (`builder.md` and the Build section of `rules.md`). With no docs agent
  installed, the main conversation updates them itself after the builder returns.
- **Input:** the plan path and the base branch.
- It updates existing docs, the README, and the changelog if the repo keeps one, in their own style. It creates a new doc
  only when the plan lists it. It never edits code, bumps a version or sets a release date.
- **Output:** the files changed and why, or "No docs affected". The code reviewer sees its edits in the diff.

Tools: Read, Glob, Grep, Bash, Edit, Write.

### 9. QA in two calls at Verify

Plan 2's two passes become separate agent calls with their own model: reconcile (`qa_write`) in the foreground, then run
(`qa_run`). `stage.mjs` prints a line for each. `contracts/qa.md` keeps its three modes, with the judgement moved out of
the run mode, so Haiku only runs cases and reports what was recorded:

- **Which cases to rerun** in a fix round is chosen by the main conversation (it knows the changed files), by plan 2's rule, and
  given to QA as a list of ids.
- **The manual test plan** is written by the reconcile pass to its own file, `manual-test-plan.md` in the task folder. The run pass
  writes `verification.md` (counts, case table, failure notes) and never touches it. The pull request's test plan uses both.
- **Severity** of a failed case is set by the main conversation.
- **Reconcile in a fix round:** only when the fix changed UI text, routes or test names. Otherwise a round only runs.
- **Counting a round with no case to rerun** (a security-only fix): `qa-run.mjs --round` accepts no ids; it adds one to `rounds`
  and runs nothing. Without `--round`, no ids stays a usage error.

### 10. Steps tab

- **Model select** next to each Agent select: "Default (Opus)", Opus, Sonnet, Haiku, "Same as chat". For the user's own
  agent the first option reads "Agent's own setting". The first option removes the key from the config.
- Switching a role between Shipline's agent and the user's own resets its model to the first option.
- Sub-rows: Plan has Planner, Research, Debugging, Wireframes, Plan review; Build has Builder and Docs; Verify has QA, Code
  review and Security review. QA has one Agent select and two model selects: "Writing test cases", "Running test cases".
- Research, Debugging, Wireframes and Docs show when they run ("For bug fixes") in place of a mode control.
- When the user picks their own agent for Research, a note reads: "Your agent's own tools apply, so it may be able to read
  the project while searching the web."
- Existing components and tokens, quiet borders (BoardUI). Every select has a visible label.

### 11. Shipping

- Agent files go in `templates/claude/agents/`, contracts in `contracts/`. The plugin build, "Commit workflow to repo" and
  `shippedAgents()` pick them up from there. `AGENT_ORDER` lists all ten in table order.
- **A team's own agent with a shipped name** (committed repos): install and upgrade already leave the file alone. At run time
  `stage.mjs` tells three cases apart from `.shipline/bin/VERSION`:
  1. **Shipline's, unedited:** listed in `files`, not in `excluded`, and its hash matches. The default model applies.
  2. **Shipline's, edited by the team:** listed, not excluded, but the hash differs. Still named as Shipline's; no default model is
     passed, so a `model:` in the file counts. An explicit choice in `steps.models` is passed.
  3. **The repo's own:** not listed, or in `excluded`. The line says "(this repo's own agent)"; no default model (an explicit one is
     passed); it gets the contract like any other own agent. For `research` the line adds that the agent's own tools apply, so the
     question must hold nothing private.

  A `VERSION` that is missing, unreadable or has no `files` record (older installs) keeps today's check that the file exists. The
  test uses a real `.shipline/bin/VERSION` for each case and asserts that a normal install gets the default models.
- Remove the unshipped 4.2.0 entries by hand, then run `hash-templates.mjs` once at the end. Released hashes and fixtures
  never change.

## Files to touch

**Templates**

- `packages/cli/templates/claude/agents/plan-reviewer.md`, `security-reviewer.md`, `researcher.md`, `debugger.md`,
  `docs-writer.md`: **create**. Decisions 4 to 8.
- `packages/cli/templates/claude/agents/planner.md`, `builder.md`, `reviewer.md`, `qa-bug-hunter.md`, `wireframe-proposer.md`:
  **modify**. `model:`; the planner loses its web tools; the builder leaves `(docs)` files alone and follows the
  accepted-findings rule.
- `packages/cli/templates/claude/skills/shipline-workflow/contracts/research.md`, `debug.md`, `docs.md`: **create**.
- `packages/cli/templates/claude/skills/shipline-workflow/contracts/plan.md`, `plan-review.md`, `security-review.md`, `qa.md`:
  **modify**. Decisions 4 to 9.
- `packages/cli/templates/claude/skills/shipline-workflow/SKILL.md`, `rules.md`: **modify**. When each agent runs, passing the
  model, the unavailable-model rule, security rounds, `(docs)` files at Build, accepted findings at Commit & PR.
- `packages/cli/templates/shipline/bin/lib.mjs`: **modify**. Roles, defaults, `CONTRACT_FILES`, `validateFlow`, `resolveFlow`.
- `packages/cli/templates/shipline/bin/stage.mjs`: **modify**. `agentLine`, `agentsBlock`, `passText`, the accepted-findings line at `pr`.
- `packages/cli/templates/shipline/bin/qa-run.mjs`: **modify**. `--round` with no ids (Decision 9).
- `packages/cli/templates/shipline/config.yml`: **modify**. Commented `models:` example and the new roles.

**Package and server**

- `packages/cli/src/install.mjs`: **modify**. `AGENT_ORDER`.
- `packages/cli/src/known-hashes.json`: **modify**. Regenerated 4.2.0 entries only.
- `packages/cli/src/ui/tasks.mjs`: **modify**. The effective models in the task view.
- `packages/cli/src/ui/machine-routes.mjs`: **modify**. `modelDefaults` in `GET /api/machine/agents`, so the UI keeps no copy.

**UI**

- `packages/ui/src/pages/settings/steps-editor.tsx`: **modify**. Decision 10.
- `packages/ui/src/lib/flow.ts`, `lib/types.ts`, `lib/api.ts`: **modify**. Models and roles.

**Tests and docs**

- `packages/cli/test/rules-migration.test.mjs`: **modify**. The unedited 4.1.0 `rules.md` case (Decision 1).
- `packages/cli/test/agents.test.mjs`: **create**. Tools and `model:` of every shipped agent; frontmatter matches
  `MODEL_DEFAULTS`; only the researcher has web tools; every contract exists.
- `packages/cli/test/flow.test.mjs`, `steps.test.mjs`, `stage-lifecycle.test.mjs`, `setup-schema.test.mjs`: **modify**. Models
  and roles: validation, snapshot, printed lines, fallback, a manifest without models, a team's own agent with a shipped name, an edited Shipline agent, the research
  line, the accepted-findings line.
- `packages/cli/test/qa-run.test.mjs`: **modify**. `--round` with no ids.
- `packages/cli/test/install.test.mjs`, `init-version.test.mjs`, `upgrade.test.mjs`, `known-hashes.test.mjs`,
  `machine.test.mjs`, `test/ui/machine-routes.test.mjs`, `test/ui/workflow-export.test.mjs`, `test/ui/setup.test.mjs`,
  `test/ui/install.test.mjs`: **modify**. The ten-agent list and `modelDefaults`.
- `scripts/a11y.mjs`: **modify**. The Steps tab with model selects, QA expanded, and the Research note.
- `docs/configuration.md`, `docs/usage.md`, `docs/install.md`: **modify**. The agents and `steps.models`.
- `packages/cli/CHANGELOG.md`, `packages/desktop/CHANGELOG.md`: **modify**.

## Alternatives considered

- **Exact versions in the picker:** rejected by the user; they go stale.
- **A hook that forces the model on every Agent call:** deterministic, but it changes tool input behind Claude Code's back.
  The parameter plus frontmatter defaults is enough, and Usage shows what ran.
- **Two QA agents, one per model:** rejected; the same role and contract, only the model differs.
- **Researcher with repo access:** rejected by the user; private code could reach a search.
- **Blocking the pull request on a security fail:** rejected by the user in favour of asking.

## Assumptions

- The Agent tool's `model` accepts `opus`, `sonnet` and `haiku` and overrides the agent file (its documented behaviour).
  The builder confirms it for a plugin agent in an app chat before building the pickers.
- `omitClaudeMd` works for a plugin agent (tested in headless chats, see Decision 6). Not covered by that test: a longer chat
  in the app, with a memory index and earlier user messages. The builder checks that case with marker words in CLAUDE.md, in
  the project's memory and in an earlier message, in default and auto mode. It looks for the markers in the subagent's
  own transcript file (`<sessionId>/subagents/`) as well as asking the agent; if the transcript doesn't record injected context,
  it says so and asks several direct questions. This runs before the rest of the researcher is built. If any marker reaches the
  researcher, the builder stops and reports, and the user decides.
- `storeFiles` lists every non-JSON file in the task folder, so `research.md` and `diagnosis.md` show in Documents with no
  UI work (checked, `tasks.mjs`).
- `isAgentValue` checks `shipline:` values against `SHIPLINE_AGENTS` (checked, `lib.mjs`).

## Behavior & edge cases

- **Invalid `models:`:** Settings shows the error and won't save. `stage.mjs start` uses the default flow, as in plan 3.
- **An older committed `stage.mjs`** ignores `models:`. It rejects the new role names in `steps.agents`; only plan 3's
  unreleased build has that check, so no released version is affected.
- **A Shipline agent not installed** (the repo removed it): "do it yourself", as in plan 3. Except research: the main conversation
  has full tools and shouldn't read raw web pages, so the line says "list the point as an unchecked assumption, or ask the
  developer".
- **`CLAUDE_CODE_SUBAGENT_MODEL_FORCE`** set by the user overrides every choice here; the docs say so.
- **The chat runs on a model outside the picker** (Fable): "Same as chat" passes that family.
- **A bug task that also needs research:** debugger first, then the researcher, then the plan.
- **Plan review set to ask, answered "Skip it":** no rounds. Same for Security review.

## Constraints

- Hook scripts stay dependency-free, Node 18+. Fixed questions don't change. The guard stays step-agnostic.
- `bin/` sources keep agent names out of backticked literals and "the X agent" phrases (plan 3, Decision 6).

## Security

- **Assets and data:** repo code, the brief, and whatever an agent sends out. Only the researcher sends anything to the web.
- **Roles:** the developer. Agents act with the developer's own Claude Code permissions and guardrails.
- **Entry points:** no new routes. `GET /api/machine/agents` (existing, authenticated) gains a constant table.
- **Secrets:** none added.
- **Abuse cases and limits:** a web page with instructions in it reaches the plan. The researcher has no Read, Bash, Edit
  or Write; its text is labelled as information; the developer approves the plan before any code is written.
- **LLM risks:** the "no private names or code in searches" rule is an instruction, not a filter. Without Read
  or CLAUDE.md, a leak is limited to the question, the folder path, the git name and the git status summary. A user's own research agent has its own tools (noted in the UI).
- **Limits by instruction only:** the planner (Write) and the debugger (Bash, Write) are told not to edit repo code; their
  tools would allow it. The guardrails apply to both.
- **Residual risk:** the researcher starts with the folder path, the git user's name and a git status summary (branch, file
  names, commit titles) and can fetch any URL, so a malicious page could get those out. The main conversation reads `research.md` and has full tools. The guardrails and plan approval are the
  remaining protection.
- **Acceptance checks:** a test that only the researcher has web tools, that it has nothing else, and that it sets
  `omitClaudeMd`; a test that the
  reviewers have no Edit or Write.

## Verification

1. **Checks:** `pnpm test:cli`, UI typecheck, format, `pnpm a11y --no-build`, `pnpm desktop:dist`, `pnpm desktop:smoke`.
2. **One real task in the built app,** which also covers plan 2's and plan 3's pending hands-on checks. In a sample repo, turn
   on both reviews, add a custom step, then run a feature that needs an outside fact and touches something sensitive.
   Expect: `research.md` with sources; plan review rounds before approval; test cases written, then run with screenshots;
   the security table and verdict; docs updated before Verify; each subagent on its default model. The builder first confirms that Usage shows a model per
   subagent; if it doesn't, read the models from the session's transcript files instead.
3. **One small bug task:** `diagnosis.md` appears before the plan and names the root cause.
4. **One changed model** (Docs to Haiku): the next task uses it; an open task doesn't.

## Open questions

None.

## Review log

### Peer review, round 1 (changes needed: 4 majors, 2 minors, 1 question)

- **R1-1 (major): an agent named `docs` corrupts the task type `docs` in the app's text.** Fixed: shipped as `docs-writer`,
  with render and migration tests.
- **R1-2 (major): the researcher still receives CLAUDE.md and git status.** Fixed: `omitClaudeMd: true`, tested and confirmed
  by the builder; the git status summary is listed as residual risk.
- **R1-3 (major): the researcher can't read its contract.** Fixed: its rules are in its agent file, and the main conversation
  passes the contract as text.
- **R1-4 (major): a team's own agent with a shipped name ran as Shipline's.** Fixed: told apart through `VERSION`; no default
  model for it.
- **R1-5 (question): accepted security findings in the pull request.** The user chose: only in the task's files.
- **R1-6 (minor): the planner keeps Write.** Fixed: criterion 5 reworded; instruction-only limits listed under Security.
- **R1-7 (minor): the final check and docs in fix rounds.** Fixed in Decision 8.
- Also fixed: `resolveFlow`'s hard-coded role list, noted under the reviewer's "Verified".

### Peer review, round 2: minor only

All round-1 findings checked in the plan and fixed.

- **R2-1 (minor): wrong `VERSION` path, and no rule for a missing one.** Fixed in Decision 11.

### Fresh review, round 1 (changes needed: 4 majors, 5 minors)

- **F1-1 (major): the researcher may start with more private text than CLAUDE.md.** Tested: `omitClaudeMd` keeps CLAUDE.md and
  rules out of a plugin agent in default and auto mode. The path and git name are added to the residual risk; the builder checks
  memory and earlier messages in an app chat and stops if anything leaks.
- **F1-2 (major): nothing carried the accepted-findings rule to the pull request.** Fixed: a file of their own, and the rule in
  `rules.md`, `builder.md` and `stage.mjs`.
- **F1-3 (major): the default model overrode a team's edited agent.** Fixed: no default is passed for an edited file.
- **F1-4 (major): the builder would write the docs first.** Fixed: `(docs)` files belong to docs-writer.
- **F1-5 to F1-9 (minor):** fixed: the role's default always applies and custom steps pass none; research has its own fallback;
  `--round` accepts no ids; judgement moved out of the Haiku pass; reconcile allowed in a fix round.

### Fresh review, round 2: minor only

All fresh round-1 findings checked in the plan and fixed.

- **R2-1 (minor): how the marker test decides.** Fixed: the subagent's transcript is searched; one new researcher per question.
- **R2-2 (minor): the run pass could damage the manual test plan.** Fixed: its own file.
- **R2-3 (minor): Decision 11 was ambiguous.** Fixed: three separate cases.
