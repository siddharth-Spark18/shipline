# Shipline 4.2.0, plan 3: customizable flow

**Status:** Approved
**Stakes:** high (changes the task manifest shape, the config schema for committed repos, and how every step is printed)
**Release:** 4.2.0 (plan 3 of 4). Built on `release/4-2-0` after plan 2 (`docs/plans/shipline-4-2-0-flow.md`, the
6-step path, QA and review at Verify), which is being built. Plan 4 (new agents: plan-reviewer, security-reviewer,
researcher; model per agent) comes after this one in the same release.

## The request

> "customizable flow, skills addition, adding more agents, updating the workflow files, cleaning up the cli for now we don't need that anymore, updating or improving our current flow"

This plan covers "customizable flow" and the "skills addition" part that ties skills to steps. Research that fed it:
`.claude/research/workflow-customization-research.md` (how other AI dev tools do it: additive customization, locks
from a higher tier, explicit skill-to-phase binding) and a codebase study of what depends on the fixed step list.

Interview answers:

- Customize means: turn steps on/off, add your own steps, reorder; configured in the app's Settings > Workflow; not
  several flows per repo.
- Where: app-wide (the one `config.yml` the app uses for every repo). A repo with Shipline committed has its own
  `config.yml` `steps:` for teammates in a terminal; **in the app, app chats follow the app's flow** in every repo (as
  guardrails do today). "Commit workflow to repo" copies the app's flow into the repo.
- Locked: Understand first; Build always on; Commit & PR then PR follow-up last.
- **Built-in steps keep their order** (Understand → Plan → Build → Verify → Commit & PR → PR follow-up). Custom steps go
  in the gaps between them and can be reordered within a gap.
- Built-in steps that can be set to ask or off: **only PR follow-up**. Plan, Verify and Commit & PR always run.
- Modes: run = always done; ask = when the task reaches it, Claude asks the developer whether to do it; off = not in new
  tasks' paths.
- Plan review (an independent reviewer reads the plan before approval) and Security review (a security pass over the
  diff at Verify, next to QA and the code review): optional, off by default.
- A custom step: a name, guidance, an optional agent, optional skills. Its guidance is a `## <Name>` section of
  `rules.md`, edited from the Steps tab.
- Skills: picked per step, explicitly ("Skills used here"); the picker lists personal skills (`~/.claude/skills`) and the
  skills of the open projects; a repo skill is mentioned at its step only in repos that have it.
- Agents: Plan, Build, Verify's QA and reviewer, and custom steps can each use Shipline's agent (default) or one of the
  user's own (`~/.claude/agents`, or the repo's `.claude/agents`); a missing one falls back to Shipline's.
- Tasks keep the flow they started with; edits apply to new tasks.
- Steps tab: a vertical list.
- Verification: customize, then run a task.

## Problem & goal

Every team gets the same path with the same agents, and the only way to add a team practice (a design review, a
changelog step, a house skill) is to edit `rules.md` prose. **Goal:** in Settings > Workflow > Steps the developer
adds custom steps between the built-in ones, sets PR follow-up and the two optional reviews to run/ask/off, picks the
agent for each agent-driven step, and ties skills to steps; new tasks follow that flow, shown with their own steps in
the task panel.

**Success criteria**

1. The Steps tab shows the 6 built-in steps in order with locks, the two review passes, and lets the developer add,
   rename, edit, reorder (within a gap) and delete custom steps; saving goes through the existing Workflow review-diff.
2. A new task's manifest holds its own step list; the task panel, `stage.mjs status` ("n of N") and Usage show those
   steps, including custom ones with their names.
3. At a custom step, `stage.mjs` prints its `rules.md` section, its agent and its skills; at a step set to ask, it tells
   Claude to ask the developer first.
4. Plan review and Security review run when set to run (or asked when set to ask), and not at all when off.
5. Editing the flow doesn't change open tasks.
6. A committed repo's terminal workflow reads its own `config.yml` `steps:`; "Commit workflow to repo" writes the app's.

## Scope

**In**

1. A `steps:` key in `config.yml` (schema, validation, defaults) for the app and committed repos.
2. Per-task step lists in the manifest (snapshot at `stage.mjs start`) and everything that reads steps from the
   manifest instead of the global list.
3. Custom steps: guidance from `rules.md`, agent, skills, ask mode.
4. Plan review and Security review passes, with their modes and agents.
5. Agent choice and skill-to-step binding, with the lists of personal and project agents and skills.
6. The Steps tab in Settings > Workflow.
7. Template prose that lists steps changes to "the steps `stage.mjs` prints".

**Out**

- New agent files (plan-reviewer, security-reviewer, researcher) and a model per agent: **plan 4**. Until plan 4 is
  built, the two reviews use the agent named in config if it exists, otherwise the main conversation does the review
  itself (Decision 5).
- Moving or switching off Understand, Plan, Build, Verify or Commit & PR; reordering built-in steps.
- Per-project flows, several flows per repo, a committed repo's flow inside the app.
- Custom steps with their own document or fixed question.
- A local, uncommitted override layer (the research's third tier).

## Surface area

- **Templates:** `lib.mjs` (flow resolution, manifest), `stage.mjs` (start, step, status, printing), the workflow
  skill and CLAUDE.md block prose, the shipped `config.yml` (a commented `steps:` example).
- **Server:** config schema (`setup-schema.mjs`), the machine settings routes (agents and skills lists, rules
  sections), task view, usage attribution and report, workflow export.
- **UI:** a Steps tab in the Workflow section; the task panel reads step names from the task.
- **Data:** `config.yml` gains `steps:`; manifest version 3 step entries gain `name`, `custom`, `agent`, `skills`, `mode`
  (4.2.0 isn't released, so version 3 is extended, not bumped).
- **API:** `GET /api/machine/agents` returns personal and project agents and skills too (Decision 7). No new routes.

## Decisions

### 1. The `steps:` key

```yaml
steps:
  plan_review: off          # run | ask | off (default off)
  security_review: off      # run | ask | off (default off)
  followup: run             # run | ask | off (default run)
  agents:                   # optional; a missing key = Shipline's agent. `shipline:<name>` = Shipline's, a bare name = yours
    plan: shipline:planner
    build: shipline:builder
    qa: qa-bug-hunter        # your own ~/.claude/agents/qa-bug-hunter.md
    reviewer: shipline:reviewer
    plan_review: shipline:plan-reviewer
    security_review: security-reviewer   # your own
  skills:                   # optional; step id -> skill names (built-in or custom ids)
    plan: [api-conventions]
    build: [api-conventions, house-style]
  custom:                   # in order; `after` is the built-in step it follows
    - id: design-review     # [a-z0-9-], 2-32 chars, unique, not reserved; made once, never changed (see below)
      name: Design review   # 1-40 chars, unique (case-insensitive) among all step names
      after: plan           # understand | plan | build | verify  (gaps before Commit & PR only)
      mode: run             # run | ask | off
      agent: null           # optional agent name
```

- **Ids:** a custom step's id is made when the step is **first saved**: the slug of its name at that save ("Design
  review" → `design-review`), with `-2`, `-3`… if taken. While unsaved, the editor keeps a temporary id. A save with a
  custom step still named "New step" is refused ("Name the step first"). After the first save the id never changes
  (skills, open tasks' snapshots, the step log and `step <id>` keep working); renaming changes only the name and its
  `rules.md` heading. Wherever a step is shown, the **name** is shown (Decision 3a), so the id is rarely seen.
- Reserved ids: `understand`, `plan`, `build`, `verify`, `pr`, `followup`, `explore`, `test`, `review`, `plan_review`,
  `security_review`, `qa`, `reviewer`.
- Skill names: `^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$` (names only, never paths). Agent values: that pattern with an
  optional `shipline:` prefix; a prefixed value must name an agent Shipline ships (or plan 4 will ship).
- **Agent values:** `shipline:<name>` is Shipline's agent; a bare name is the user's own (personal or the repo's).
  Both can be picked even when the names are the same (the user chose this; this user has `qa-bug-hunter`,
  `security-reviewer`, `researcher`, `wireframe-proposer` in `~/.claude/agents`). Defaults are `shipline:planner`,
  `shipline:builder`, `shipline:qa-bug-hunter`, `shipline:reviewer`, `shipline:plan-reviewer`,
  `shipline:security-reviewer`. `machine.mjs`'s `AGENTS` (the names `renderMachineText` rewrites) and
  `renderSystemPrompt`'s agent list (`:166`) are derived from the agent files actually shipped in
  `templates/claude/agents/` (read at setup), not a hand-kept list, so plan 4's agents join them when their files exist.
- `custom` entries with `after: verify` sit between Verify and Commit & PR. Custom steps with the same `after` keep
  their list order.
- `validateFlow(steps)` in `lib.mjs` returns `{ flow, errors }`; Setup's validation (`setup-schema.mjs`) and
  `stage.mjs` both use it. An invalid `steps:` in `stage.mjs start` falls back to the default flow and prints the errors
  (never blocks a task). `steps` is added to `KNOWN_FIELDS.config.top`.
- The existing `skills:` key (repo skills listed at every step) stays as it is.

### 2. Per-task step lists

- `stage.mjs start` resolves the flow (`resolveFlow(cfg)`: the built-in steps in order with the custom steps inserted,
  `off` custom steps and an `off` followup left out) and writes it into the manifest: each step `{ id, name, status,
  updated, custom?: true, mode, agent?, skills?, document? }`. Plan review and Security review are not steps; their
  modes and agents are saved as `manifest.passes = { plan_review: { mode, agent }, security_review: { mode, agent } }`.
- `STEPS` stays as the built-in definitions. Everything that walks steps uses `manifest.steps`:
  - `moveToStep`, `skipStep` find the index in `manifest.steps` (today they use `STEP_IDS` positions, which breaks with
    any other list);
  - `stepById` becomes `taskStep(manifest, id)`;
  - `describeCurrent`'s "n of N" counts `manifest.steps`;
  - `step <id>` lists `manifest.steps` ids in its usage and errors.
- A version-3 manifest without names (written by plan 2's build during development) gets names and modes from `STEPS`
  when read; nothing else changes. `migrateManifest` (version 2 → 3) writes the built-in names.
- **Locks:** "always runs" is enforced in the configuration (Plan, Build, Verify, Commit & PR can't be set to off, and
  `validateFlow` rejects it); at run time the skip rules stay as today (`understand` can't be skipped, `pr` can't once
  the commit is approved; any other step can be skipped with a reason, as plan 2's small change needs, and `finish`
  still skips what's left).

### 3. Printing a step

- Guidance: the `## <step name>` section of `rules.md`. Custom steps use a new `findLevel2Section` (level-2 headings
  only; `findSection` matches any level). A custom name may not equal a built-in step's name, `Shipline rules`, or any
  `###`-or-deeper heading in `rules.md`; a `##` heading with its name *is* its section. `validateFlow(steps, {
  rulesText })` checks this when given the rules text; the Workflow save (`machine-routes.mjs:136-166`) validates the
  config and rules drafts together by passing the rules draft (or the saved file) in; for a built-in step without one, `DEFAULT_STEP_GUIDANCE`; for a
  custom step without one, "No guidance written for this step yet: ask the developer what it should do." (never
  `undefined`).
- After the guidance, `stage.mjs` prints:
  - **Agents:** one line per role at the step, each with its contract: at Plan, the planner, the plan review (when on or
    ask) and QA for writing cases after approval; at Build, the builder; at Verify, QA, the reviewer and the security
    review (when on or ask); at a custom step, its agent if set. For a user agent:
    "(your own agent; if it isn't installed here, use Shipline's `<default>` instead)" for built-ins, "(if it isn't
    installed here, do the step yourself)" for custom steps. In a committed repo in a terminal, a bare name the repo
    also has in `.claude/agents` resolves to the repo's agent (Claude Code's precedence); the docs say so.
  - **Skills:** "Skills to use at this step: a, b". Only skills that exist: a personal skill
    (`<CLAUDE_CONFIG_DIR or ~/.claude>/skills/<name>/SKILL.md`) or a repo skill (`<root>/.claude/skills/<name>/SKILL.md`); others are left
    out silently. The repo-wide `skills:` line stays as today.
  - **Ask mode:** "This step is set to ask: before doing it, ask the developer with AskUserQuestion: \"Do the <name> step
    now?\" (options \"Yes\" and \"Skip it\"). On Skip it, run `stage.mjs step <this id> --skip \"Skipped by the
    developer\"`" (the existing skip form, which marks it skipped and moves to the next pending step). For the last step
    of the task (PR follow-up), the Skip text is "run `stage.mjs finish`". Not a fixed question; nothing is recorded
    beyond the skip.
- **3a. Names, not ids, wherever a step is shown:** `stage.mjs status` rows (`stepRows`), the `prompt-submit.mjs` and
  `session-start.mjs` context lines ("current step \"Design review\" (`design-review`)": name, then the id Claude passes
  to `step`), the task panel, the review pages (`live-review-page.tsx:78`, `what-happened.tsx:23`, which build labels
  from the id today: use the task step's `name`, falling back to the id) and Usage.
- The `devLine` stays tied to `verify`; plans and wireframes stay tied to `plan`; PR watching to `followup` (locked ids).

### 4. PR follow-up off or ask

- Off: the path ends at Commit & PR. `stage.mjs` at `pr` says "PR follow-up is off: run `stage.mjs finish` after the PR
  is open." `finish` without a `followup` step works (its fallback today names `followup`: use the last step instead).
  PR watching (`pr-watch.mjs:252`) never sees the task, as intended. `finishTaskFromUi` (`src/ui/tasks.mjs:552`) logs the
  finish under the task's last step id instead of `followup`.
- Ask: when the task reaches `followup`, the ask-mode text (Decision 3); Skip finishes the task.

### 5. Plan review and Security review

- **Plan review** (at the end of Plan, before the approval question): mode run → the main conversation gives the plan
  path, brief path and nothing else to the plan-review agent (`steps.agents.plan_review`, default `shipline:plan-reviewer`, from
  plan 4); if that agent isn't installed, it reviews the plan itself in a fresh read and says so. Findings are shown in
  chat as a table (like plan 2's code review); the main conversation fixes the plan, then asks the approval question.
  Mode ask → asks "Run a plan review before approval?" first. One pass, no loop.
- **Security review** (at Verify, in parallel with QA and the code review): the security-review agent
  (`steps.agents.security_review`, default `shipline:security-reviewer`, from plan 4) gets the plan, the diff and untracked files,
  and the security core and stack files (plan 2 Decision 10); same fallback; findings as a table; blockers and majors go
  through plan 2's fix round.
- `rules.md` doesn't mention the passes. `stage.mjs` prints the pass instructions after the step's guidance (like the
  dev-app line) from `manifest.passes`: nothing when off, the run text when on, the ask text ("Ask the developer: \"Run
  a plan review before approval?\"" / "\"Run a security review now?\"", options "Yes" / "Skip it") when ask.

### 6. Agents per step

- Agent-driven roles: `plan` (planner), `build` (builder), `qa` (qa-bug-hunter), `reviewer` (reviewer), the two passes,
  and custom steps.
- `stage.mjs` prints the configured name at the step (Decision 3). The workflow skill and `rules.md` say "the agent
  `stage.mjs` names for the step" instead of hard-coded names.
- **Printing names at run time:** `renderMachineText` rewrites template text once at setup and can't touch names that
  come from `config.yml` while a task runs. So `stage.mjs` prints the configured value: `shipline:<name>` stays
  `shipline:<name>` in machine mode and becomes `<name>` in a committed repo (where Shipline's agents are the repo's
  `.claude/agents` files); a bare name is printed as it is. The `bin/` sources keep agent names out of backticked
  literals and "the X agent" phrases (which `renderMachineText` rewrites with `code: true`), so nothing is prefixed
  twice. `workflow-export.mjs` (`:200`) turns `shipline:<name>` back into `<name>` using the same shipped-agents list.
- **Installed or not:** a Shipline agent (`shipline:` value) counts as installed when its file exists (`<plugin>/agents/<name>.md` in machine
  mode, `.claude/agents/<name>.md` in a committed repo). Not installed (plan 4's agents before plan 4 is built, or an
  agent the repo excluded) → `stage.mjs` prints "do this yourself" instead of the agent line. A user agent is never
  checked (Claude Code finds it, or the fallback text applies).
- **The contracts travel with the step, not the agent:** what Shipline's flow needs from an agent moves out of the
  agent files into `skills/shipline-workflow/contracts/`: `plan.md` (the plan document's sections), `qa.md` (the
  `test-cases.json` shape, `stage.mjs cases`, `qa-run.mjs`, reconcile rules, `verification.md`), `review.md` (inputs and
  the findings table), `security-review.md`, `plan-review.md`. Shipline's agent files point at them. `stage.mjs`
  prints, with each agent line, "Give the agent `<contract path>`: its output must follow it." so a user's own agent
  gets the same contract. Paths: `stage.mjs` builds the printed path itself (machine mode:
  `machineDir()/plugin/skills/shipline-workflow/contracts/<role>.md`, from `lib.mjs`'s own machine paths; committed:
  `.claude/skills/shipline-workflow/contracts/<role>.md`). The pointers written inside Shipline's agent files and the
  workflow skill are template text, so `renderMachineText` gets a rewrite rule for
  `.claude/skills/shipline-workflow/contracts/` → the plugin's contracts folder (next to the `security/` and `rules.md`
  rules, `machine.mjs:129-136`), and `workflow-export.mjs` gets the reverse rule. A test renders the plugin and checks
  that every absolute path in its files exists. A user agent that doesn't follow it shows up as a failed `stage.mjs cases` (QA) or a missing
  table, and the main conversation does that part itself.

### 7. Lists for the pickers

`GET /api/machine/agents` (machine-routes `:262`) returns:

```
{
  agents: [{ name, description }],            // Shipline's (as today)
  skills: [...],                               // Shipline's (as today)
  personal: { agents: [{ name, description }], skills: [{ name, description }] },   // ~/.claude/agents/*.md, ~/.claude/skills/*/SKILL.md
  projects: [{ id, name, agents: [...], skills: [...] }]                            // each registered project's .claude/agents and .claude/skills, Shipline's own excluded
}
```

- Descriptions from frontmatter `description:` (first 200 characters); files over 256 KB or unreadable are skipped.
- The personal folder is `CLAUDE_CONFIG_DIR` when set, else `~/.claude` (`os.homedir()`), as `transcript.mjs:23` and
  `trust.mjs:23` already do; `stage.mjs`'s skill check uses the same rule.

### 8. The Steps tab

A fourth tab in Settings > Workflow ("Steps"), saved with the other tabs through the existing draft and review-diff
dialog (it edits `config.yml`'s `steps:` and `rules.md`'s custom sections).

- A vertical list, top to bottom: Understand · [gap] · Plan (with a "Plan review" sub-row) · [gap] · Build · [gap] ·
  Verify (with "QA", "Code review" and "Security review" sub-rows) · [gap] · Commit & PR · PR follow-up.
- Built-in rows show a lock icon and "Always runs" (PR follow-up: a run/ask/off segmented control). Rows expand
  (`aria-expanded`) to: Agent (a select: "Shipline's <name>" first, then personal agents, then project agents with the
  project's name), Skills used here (a checklist grouped Personal / per project, each with its description), and for
  custom steps Name, Guidance (a textarea that writes its `rules.md` section), Mode, Delete.
- Each gap has "+ Add step" (a text button); a new step gets the name "New step", mode run, and is expanded. Custom
  steps in a gap reorder by drag and by "Move up" / "Move down" buttons (keyboard and screen readers).
- Renaming a custom step renames its `## ` section in `rules.md` (level-2 headings only); deleting removes the section
  (shown in the diff).
- Validation errors from `validateFlow` show under the row. BoardUI look: quiet borders, small badges, existing tokens.
- Phone: Settings is desktop-only today; unchanged.

### 9. Committed repos

- `config.yml` `steps:` is read by the committed `stage.mjs` in a terminal (same `lib.mjs` code).
- "Commit workflow to repo" (`workflow-export.mjs`) already copies the machine `config.yml` and `rules.md`; the
  `steps:` key and custom sections come with them.
- The shipped `config.yml` template gets a real `steps:` key with the defaults (`plan_review: off`,
  `security_review: off`, `followup: run`, `custom: []`) and comments, placed after `skills:`, and `steps` is added to
  `configLayout()` so `emitConfig` keeps its place and comments. `config.yml` is team-owned (not hashed).
- An older committed `stage.mjs` ignores `steps:` (unknown keys are ignored).

### 10. Template prose

The workflow skill, `rules.md`, `claude-md-section.md` and agent descriptions stop listing steps as a fixed sequence:
"the steps `stage.mjs` prints for this task" plus the built-in list as the default. `shipline-setup/SKILL.md` says
custom steps are added in the app (Settings > Workflow > Steps) or under `steps.custom` in `config.yml`.

## Files to touch

**Templates** (new 4.2.0 hashes, regenerated once at the end of the release's template edits)

- `packages/cli/templates/shipline/bin/lib.mjs`: **modify**. `validateFlow`, `resolveFlow`, manifest step entries and
  `passes`, `moveToStep`/`skipStep`/`taskStep` on `manifest.steps`, the locks, `finishTask` without `followup`.
- `packages/cli/templates/shipline/bin/stage.mjs`: **modify**. `start` snapshot, printing (Decision 3), names in `stepRows`,
  "n of N", `finish` fallback, PR follow-up off text.
- `packages/cli/templates/claude/skills/shipline-workflow/SKILL.md`, `rules.md`: **modify**. Decisions 5, 6, 10.
- `packages/cli/templates/claude/skills/shipline-setup/SKILL.md`: **modify**. Decision 10.
- `packages/cli/templates/claude/agents/*.md`: **modify**. Descriptions without fixed step names; the format rules
  move to the contracts and the agents point at them.
- `packages/cli/templates/shipline/bin/prompt-submit.mjs`, `session-start.mjs`: **modify**. Step name in the context
  lines (Decision 3a).
- `packages/cli/src/machine.mjs`: **modify**. `AGENTS` and `renderSystemPrompt`'s list derived from the shipped agent
  files; the `contracts/` rewrite rule.
- `packages/cli/src/ui/workflow-export.mjs`: **modify**. The reverse rewrites (`:200`): shipped-agents list and
  `contracts/`.
- `packages/cli/src/ui/tasks.mjs` `finishTaskFromUi`: the last step id (Decision 4).
- `packages/ui/src/pages/review/live-review-page.tsx`, `packages/ui/src/pages/review/what-happened.tsx`: **modify**. Step labels from the task step's name.
- `packages/cli/templates/claude-md-section.md`: **modify**. Decision 10.
- `packages/cli/templates/shipline/config.yml`: **modify**. The `steps:` key with defaults (Decision 9).
- `packages/cli/src/setup-schema.mjs` `configLayout()` (`:157`): `steps` in the layout (same file as the schema entry
  above).
- `packages/cli/templates/claude/skills/shipline-workflow/contracts/*.md`: **create**. Decision 6.

**Server**

- `packages/cli/src/setup-schema.mjs`: **modify**. `steps` in `KNOWN_FIELDS`; validation through `validateFlow`.
- `packages/cli/src/ui/machine-routes.mjs`: **modify**. Decision 7.
- `packages/cli/src/ui/tasks.mjs`: **modify**. Step names, `custom`, `mode`, `agent`, `skills` from the manifest;
  `passes`.
- `packages/cli/src/ui/usage/report.mjs`, `attribute.mjs`: **modify**. Rank steps by the task's own order and carry
  each step's name from the manifest into the task summary.
- `packages/ui/src/pages/usage/usage-detail-page.tsx`: **modify**. Show the step's name (fall back to the id).

**UI**

- `packages/ui/src/pages/settings/settings-page.tsx`: **modify**. The Steps tab in the Workflow segmented control and
  its draft; `steps` is left out of the Tasks & plans dirty check (`configChanged`, `:312-319`) and has its own dot.
- `packages/ui/src/pages/settings/steps-editor.tsx`: **create**. Decision 8.
- `packages/ui/src/lib/flow.ts`: **create**. Validation only, mirroring `validateFlow` for inline errors (the server is
  the authority). The editor works on the parsed `config.model.steps` the settings API already sends; `emitConfig`
  writes it.
- `packages/ui/src/lib/types.ts`, `lib/api.ts`: **modify**. Types and the agents/skills lists; task step fields.
- `packages/ui/src/components/task-panel.tsx`: **modify**. Names and a "custom" mark from the task; agent and skills
  on the step row when set.
- `packages/ui/src/lib/stages.ts`: **modify**. Remove the unused `STEP_IDS` list.

**Tests and docs**

- `packages/cli/test/flow.test.mjs`: **create**. `validateFlow` (every rule), `resolveFlow` (gaps, order, off).
- `packages/cli/test/steps.test.mjs`, `stage-lifecycle.test.mjs`, `status.test.mjs`: **modify**. Per-task lists,
  custom steps, ask and Skip (including the last step), locks, followup off, "n of N", printing names.
- `packages/cli/test/machine.test.mjs`: **modify**. Every absolute path in the rendered plugin exists; `AGENTS` follows
  the shipped files; `shipline:` values printed as-is in machine mode and bare in a committed repo.
- `packages/cli/test/ui/machine-routes.test.mjs`: **modify**. The lists; saving `steps:` and custom `rules.md` sections.
- `packages/cli/test/setup-schema.test.mjs`: **modify**. `steps` validation.
- `packages/cli/test/ui/usage-*.test.mjs` (the report test): **modify**. Custom step order.
- `scripts/a11y.mjs`: **modify**. The Steps tab (collapsed, a row expanded, a custom step with an error), a task with
  a custom step in the panel.
- `docs/configuration.md`, `docs/usage.md`: **modify**. `steps:`, the Steps tab.
- `packages/cli/CHANGELOG.md`, `packages/desktop/CHANGELOG.md`: **modify**.

## Alternatives considered

- **Reorder built-in steps** (the user's first idea): rejected after the research (no tool allows it) and the code study
  (Plan → Build → Verify → PR depend on each other); custom steps go in the gaps instead.
- **Running tasks pick up changes:** rejected; tasks keep their snapshot.
- **Skills matched by description:** rejected for explicit per-step picks (auditable, no guessing).
- **Guidance inline in `config.yml`:** rejected; all step guidance lives in `rules.md`.
- **A table UI:** rejected for the vertical list.
- **Repo's flow in the app for committed repos:** rejected; the app's flow applies in the app, like guardrails.
- **Reviews as separate movable steps:** they stay passes inside Plan and Verify, since built-in order is fixed and the
  plan review must run before approval.

## Assumptions (checked where noted)

- `moveToStep`/`skipStep` index the manifest by `STEP_IDS` positions (`lib.mjs:884-939`; checked by the code study).
- App chats in committed repos use the machine workflow (`machine.mjs` system prompt for committed repos, `:451-456`;
  checked).
- `loadMachineConfig` reads the global `config.yml` (`lib.mjs:227-235`; checked), so `steps:` there reaches every app
  chat.
- Claude Code finds a user agent by its bare name in a chat that loads `~/.claude` (app chats do).

## Behavior & edge cases

- **Invalid `steps:`** (hand-edited): Settings shows the errors and won't save; `stage.mjs start` uses the default flow
  and prints the errors.
- **A custom step's agent or skill missing in a repo:** the fallback text (Decision 3); never an error.
- **Two custom steps with the same name:** rejected by validation (their `rules.md` sections would collide).
- **Deleting a custom step while a task uses it:** the task keeps it (snapshot); its guidance is gone, so it prints the
  "no guidance" line.
- **A custom step named like an existing `##` section of `rules.md`:** that section is its guidance (it's the same
  name). Named like a built-in step, the title or a deeper heading: rejected ("pick another name").
- **Custom id given to `step` from an old habit (`test`, `review`):** reserved ids, so plan 2's mapping still works.
- **PR follow-up off and the developer asks to address PR comments later:** `pr-feedback` still works on its own (it
  isn't gated by step).

## Constraints

- Hook scripts stay dependency-free, Node 18+.
- Fixed questions' texts, options and kinds don't change.
- The guard stays step-agnostic: modes are guidance, never a hook gate.
- Released hashes never change.

## Security

Security: no sensitive surface. The feature reads names and descriptions of the user's own agents and skills from
`~/.claude` and registered projects (local files the user owns), served by the existing authenticated machine route (the
laptop and paired phones of the same user), and writes `config.yml` and `rules.md` through the existing authenticated settings save. Names are
validated as plain identifiers, never used as paths without joining under the fixed folders; file reads are capped at
256 KB. The scan of each project's `.claude/agents` and `.claude/skills` doesn't follow symlinks out of those folders
(realpath containment; entries resolving elsewhere are skipped). Custom steps add guidance text only; they can't change guardrails or permissions.

## Verification

1. **Checks:** `pnpm test:cli`, UI typecheck, format, `pnpm a11y --no-build` (new states), `pnpm desktop:dist`,
   `pnpm desktop:smoke`.
2. **By hand in the built app:** add a custom step "Design review" after Plan with a personal agent and a personal
   skill, set Plan review to run, set PR follow-up to ask; save. Run a small task in a sample repo: the panel shows 7
   steps with the custom one; at Plan the plan review runs before approval; at Design review `stage.mjs` prints its
   guidance, agent and skill and Claude uses them; at PR follow-up Claude asks first.

## Open questions

None.

## Review log

### Peer review, round 1 (changes needed: 4 majors, 5 minors, 1 question)

- **R1-1 (major): agent names from config aren't rewritten to `shipline:` at run time; the user's personal agents share
  Shipline's names.** Fixed: one `SHIPLINE_AGENTS` list (with plan 4's names); `stage.mjs` prefixes in machine mode;
  colliding personal agents are hidden; "installed" is checked by file, else "do this yourself".
- **R1-2 (major): the run-time skip lock relied on an undetectable "small change".** Fixed: "always runs" is enforced in
  configuration only; run-time skip rules stay as today.
- **R1-3 (major): swapping an agent drops the format contract in Shipline's agent files.** Fixed: contracts move to
  `shipline-workflow/contracts/` and are handed to whichever agent runs the role.
- **R1-4 (major): `rules.md` can't name passes per task.** Fixed: `stage.mjs` prints pass text from `manifest.passes`.
- **R1-5 (minor): heading lookup could match the wrong level.** Fixed: level-2 only for custom steps; colliding names
  rejected.
- **R1-6 (minor): Usage wouldn't show custom names.** Fixed: names carried from the manifest; the detail page shows them.
- **R1-7 (minor): `CLAUDE_CONFIG_DIR`.** Fixed.
- **R1-8 (minor): Settings save details.** Fixed: own dirty dot; `flow.ts` validation only; `steps:` a real key in the
  shipped layout.
- **R1-9 (question): custom ids.** Answered in Decision 1: made once from the name at creation, never changed.
- **R1-10 (minor): several agents per step.** Fixed: one line per role, with its contract.

### Peer review, round 2: minor only

All round-1 findings checked in the plan and fixed.

- **R2-1 (minor): the edge case contradicted the heading rule.** Fixed: a heading that isn't the step's own is rejected.
- **R2-2 (minor): no rewrite rule for the contract path.** Fixed: `stage.mjs` builds the path per mode; nothing to reverse
  on export.
- **R2-3 (minor): double prefix and the export's own list.** Fixed: no prefix on `shipline:` names, no agent names in
  backticked `bin/` literals, and the export uses `SHIPLINE_AGENTS`.

### Fresh review, round 1 (changes needed: 3 majors, 4 minors)

- **F1-1 (major): Shipline's agent files would point at a `contracts/` path that doesn't exist in the app.** Fixed: a
  `renderMachineText` rule and its reverse in the export; `stage.mjs` builds its path from `lib.mjs`'s machine paths; a
  test checks every path in the rendered plugin exists.
- **F1-2 (major): every custom id would be `new-step`, `new-step-2`, shown in many places.** Fixed: the id is made at
  first save from the name ("New step" refused); names are shown everywhere a step is (Decision 3a, with the hook
  scripts and review pages added).
- **F1-3 (major, asked the user): same-named personal agents were hidden.** The user chose to list both. Config stores
  `shipline:<name>` for Shipline's and bare for theirs; `AGENTS` follows the shipped files, so plan 4's names aren't
  rewritten before they exist.
- **F1-4 (minor): `--skip-current` duplicated `step <id> --skip` and broke on the last step.** Fixed: the existing form;
  the last step's Skip runs `finish`.
- **F1-5 (minor): `finishTaskFromUi` logged `followup`.** Fixed: the task's last step.
- **F1-6 (minor): the heading rule was ambiguous.** Fixed: a `##` heading with the name is the step's section; built-in
  names, the title and deeper headings are rejected; `validateFlow` takes the rules text; config and rules validated
  together on save.
- **F1-7 (minor): "desktop-only" was wrong; symlinks.** Fixed in Security.

### Fresh review, round 2: minor only

All fresh round-1 findings checked in the plan and fixed.

- **R2-1 (minor): the name pattern rejected `shipline:` values.** Fixed: a separate agent-value rule.
- **R2-2 (minor): Decision 5 gave bare default names.** Fixed: `shipline:plan-reviewer`, `shipline:security-reviewer`.
