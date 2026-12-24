# Shipline 4.2.0, plan 5: checkpoints, workers and skills

**Status:** Approved
**Stakes:** high (config schema, the task manifest, files written under `~/.claude`, a model call that drafts them)
**Release:** 4.2.0. Built on `release/4-2-0` after plan 4 (`docs/plans/shipline-4-2-0-agents.md`). The layout round (other
settings pages, All projects board, question card, Live review list) is a separate plan after this one.
**Design:** `.claude/wireframes/settings-layout/index.html`, screens 4C-1 to 4C-6 (chosen by the user).

## The request

> "i feel like this is too confusing , like which agent will use which skills, or where the skills will be used or how to add a new skill or a new agent ?"

> "for me the steps are the path checkpoints, and to reach each checkpoint a certain agent or a specilist is required or at least a skill is required if not an agent"

Interview answers:

- **Claude as the worker:** Plan and Build only. QA and the reviews always use an agent.
- **Plan has two workers:** Claude does the interview and the Planner writes the plan, each with its own skills. Skills set at Plan
  today stay with Claude.
- **Changing the worker:** the skills stay, the model goes back to the new worker's default.
- **Drafting:** from the description only, on Sonnet. No project files are read.
- **Managing your own:** create, edit and delete. Delete goes to the Trash and takes the item out of the checkpoints using it.
- **Phone:** choose agents and skills, never write files.
- **Proof:** automated tests plus one real run.

## Problem and goal

A skill ticked on a step is printed to the main chat only. The agent that does the work never gets it. The Steps tab doesn't say
who does each step, and the app has no way to add a skill or an agent.

**Success criteria**

1. Every checkpoint shows who does it, their skills and their model.
2. A skill chosen for an agent at a checkpoint is read by that agent, with no permission prompt in a chat started after the save.
3. A skill or an agent can be created, edited and deleted in the app, and nothing is written before the user presses Save.
4. Agents & skills shows where each one is used.
5. With no settings changed, `stage.mjs` prints the same agents and models as today.

## Scope

**In:** the Steps tab as 4C; skills per worker and their delivery; Claude as the worker for Plan and Build; pickers; create,
edit, duplicate and delete; the library page; tests, changelog, workflow text.

**Out**

- The layout round. A marketplace, or importing skills. Extra files inside a skill (only `SKILL.md` is edited; others are kept).
- Editing Shipline's own agents and skills. Skills for the researcher (it can't open files).
- Drafting from project files. Changing which steps are locked.
- Read permission for chosen skills in terminal sessions: Claude Code asks there, as it does today.

## Decisions

### 1. Workers and settings (`steps:` in config.yml)

- `steps.skills` is keyed by **worker**: `understand`, `plan` (Claude's interview), `planner` (the Planner), `build`, `qa`, `reviewer`, `plan_review`, `security_review`,
  `debug`, `docs`, `wireframes`, `pr`, `followup`, and custom step ids. `research` is refused: "The researcher can't open files".
- `plan` keeps its meaning: skills for Claude in the chat during Plan, so existing settings go on working. `planner` is new. `build`
  now goes to the Builder, who does that work. The unreleased key `verify` is still read: its skills go to `qa` and `reviewer` when
  those keys are absent. The app writes only the new keys.
- `steps.agents.plan` and `steps.agents.build` accept `chat`: Claude does it in the chat. Any other role refuses it. `chat` can't
  be used as the name of an agent created in the app.
- A model set for a role whose agent is `chat` is refused on save. The app removes it when the worker changes.
- `planner` joins `RESERVED_STEP_IDS`, which already has the other worker keys.
- With `agents.plan: chat`, Claude gets the skills of both `plan` and `planner`.
- A custom checkpoint needs an agent, a skill or a rules.md section with text under its heading. **Only the Steps form** refuses to
  save without one, also when the draft of the Rules tab empties the section. The server doesn't refuse it, so a hand-written step
  never blocks saving a guardrail or a delete clean-up. `validateFlow` in `lib.mjs` doesn't fail on it, because an error there resets the whole flow; `stage.mjs` keeps today's
  "No guidance written" text for a hand-edited file.

### 2. The task manifest

- `resolveFlow` also returns `skills: { <worker>: [names] }`, stored as `manifest.skills`. Step entries of custom steps keep
  `skills`. The manifest version stays 3.
- A task started before this has no `manifest.skills`: its step's `skills` go to Claude for Plan, to the Builder for Build, to
  `qa` and `reviewer` for Verify, to a custom step's agent, and to Claude for the other steps.
- A changed setting applies to new tasks only, as today.

### 3. How a skill reaches its worker

`stage.mjs` prints the skills on the worker's own line, replacing the "Skills to use at this step" line:

- **An agent:** "Put this in the agent's prompt: before you start, read these skill files and follow them: `<path>`, ...".
- **Claude:** "Before you start, read these skill files and follow them: `<path>`, ...". The path works for every skill, also one
  that turns off being invoked by the model. With `plan: chat` the line still says to follow the Plan contract, as today's "do it
  yourself" line does.
- The path is the full path of `SKILL.md`: the **personal** skill when it exists, else the repo's `.claude/skills/<name>`. That is
  the order Claude Code itself uses, and a cloned repo can't replace a skill the user chose.
- At Plan, Claude's skills are printed as a line of their own before the agent lines, for the interview.
- **When Claude does the work instead:** where `stage.mjs` knows the agent is missing, it prints the Claude wording. For the user's own
  agent, which it can't check, it adds "if you do it yourself, read them yourself".
- **An agent without the Read tool** isn't given skills. `stage.mjs` reads the `tools:` line of the agent's file, Shipline's
  included (the researcher at a custom checkpoint); no line means all tools. For a name in both places the project's file counts, as
  Claude Code does for agents. It prints "(its skills are left out: this agent can't read files)".
- QA gets its skills in all its calls (writing, reconciling, running).
- A skill that isn't installed is left out, as today. Shipline's contract wins over a skill, and the line says so.
- Three texts tell a reviewer it gets "only" some paths: `passText` in `stage.mjs` ("and nothing else"), and line 3 of
  `contracts/plan-review.md` and `contracts/review.md`; `rules.md` has one more. Each becomes "only the paths, and the skill files
  `stage.mjs` names", so the independent reviews stay independent.
- `skills:` (the repo-wide list) is unchanged.

**Permission (tested 2026-12-23 with Claude Code):** outside Auto mode a file in `~/.claude/skills` can't be read without asking.
An allow rule for that one skill fixes it, and a linked skill needs a second rule for its real folder. So the rules are worked out
**each time a chat process starts**, by a new `chatSettings(root, chatId)` in `machine.mjs`:

- It takes the personal skills named in the current `steps.skills` and in `manifest.skills` of the project's unfinished tasks. That
  covers settings changed by hand or by `/shipline-setup`, and a running task whose skill was since changed in Settings.
- Names from both places must pass `isSkillName`, and the folder must sit directly under the personal `skills/` folder and have a
  `SKILL.md`; others are dropped (a chat can write to the task store). `readOpenTasks(root)` in `tasks.mjs` lists the tasks.
- For each it adds `Read(/<absolute folder>/**)`, plus one for the real path when different. Nothing broader.
- It writes `<machine>/chat-settings/<chatId>.json` and the chat starts with that file: the machine settings plus the rules. When
  the project's terminal toggle is on, the file holds **only** the rules, because the hooks already come from the project's
  `settings.local.json`. A chat worktree always gets the full file, as today.
- With no personal skill to allow, no file is written and chats start exactly as today.
- The file is removed when the chat process ends, and leftovers are removed when the app starts. If it can't be written, the chat
  starts as today and the reason is logged: Claude Code then asks.
- A skill chosen while a chat is running is covered from that chat's next start.
- A project's own skills are inside the project and need no rule.

### 4. The Steps tab (4C-1, 4C-5)

- **Left:** the path, with each checkpoint's number, name and worker. "Add checkpoint" sits in the four gaps.
- **Right:** the chosen checkpoint: Done by, skills as chips, model, then optional reviews, then "Helpers, only when needed".
- Names shown: Planner, Builder, **QA tester**, **Reviewer**, Plan reviewer, Security reviewer, Researcher, Debugger, Wireframes,
  Docs writer. Your own agents show their own name. Only labels change, never file names.
- Claude has no model select: "Claude uses the chat's model here."
- **Plan** shows two blocks: "Interview", done by Claude (no Change button), and "Writing the plan", done by the Planner. When Claude
  does both, they become one block with all the skills.
- **An agent that can't read files:** Add skill is off, with that reason. Skills already there stay as chips marked "Not used: this agent
  can't read files". The Change dialog says it before you confirm, and so does the editor when you untick "Can read files" on an
  agent that has skills somewhere. Saving is allowed.
- The chosen checkpoint is in the URL (`#/settings/workflow/steps/<id>`; an unknown id opens Build), so Back works. An unsaved
  checkpoint is not put in the URL.
- **Narrow windows:** at 1024px both panes stay and the path shows names only. Below 768px the path is one screen and a
  checkpoint opens as a second, with Back.
- Reordering keeps today's up and down buttons. Deleting a custom checkpoint keeps today's confirmation.

### 5. Pickers (4C-2, 4C-3)

- **Add skill:** search, "Your skills", then each project ("Applies in projects that have it"), then Create new skill.
- **Change:** Claude (Plan, Build and custom checkpoints only), the Shipline agent made for the job, your agents, project agents,
  then the other Shipline agents under "Other agents". The researcher is offered only for Research and custom checkpoints.
- A project skill with the same name as a personal one is off in the list: "Your own skill with this name is used".
- Both change the form only; the page's Save bar writes. "Create new" is hidden on a phone.

### 6. Create, edit, duplicate, delete (4C-4, 4C-6)

New module `src/ui/library.mjs`. Every route below is laptop-only (`laptopOnly(who)`).

| Route | Body | Result |
|---|---|---|
| `POST /api/machine/library/draft` | `{ kind, description }` | `{ name, description, text }` |
| `GET /api/machine/library/item` | query `kind, scope, name` (`scope: shipline` for an agent, read only) | `{ description, text, tools, model, file, realFile, hash }` |
| `PUT /api/machine/library/item` | `{ kind, scope, name, description, text, tools?, model?, baseHash }` | `{ hash }` |
| `DELETE /api/machine/library/item` | `{ kind, scope, name, hash }` | `{ removedFrom: [labels] }` |

- `kind` is `agent` or `skill`. `scope` is `personal` or a registered project id; a worktree id means its main project. `PUT` and
  `DELETE` refuse `shipline`.
- **New names:** `^[a-z0-9][a-z0-9-]{0,63}$`; not one of Shipline's agents, not `shipline-*`, not `chat`. An existing name returns
  409 "You already have a <kind> called <name>". There is no rename.
- **Limits:** text 1 byte to 200 KB; a new or changed description 1 to 1,024 characters on one line.
- **Descriptions on edit:** the item route returns the full description (the list's reader cuts it to 200 characters and is not
  used here). When it comes back unchanged, its front matter lines are left exactly as they are, whatever their length or YAML
  style (`>`, `>-`, `|`), and no limit applies.
- **Create** (`baseHash: null`) makes the missing folders and writes the front matter and text. `description` is written as a
  quoted YAML string.
- **Edit** needs the current hash, else 409 "It changed on disk since you opened it". Only the edited front matter lines change;
  every other line and unknown key is kept. A linked file is written at its real location, never replaced by a plain file.
- **Agent tools:** Can read files = `Read, Glob, Grep`; Can edit files = `Edit, Write`; Can run commands = `Bash`; Can use the web =
  `WebSearch, WebFetch`. A new agent starts with reading only. When an existing file's tools don't match these groups exactly, or
  it has no `tools:` line, the form shows them as text, "Set in the file", and leaves them alone. The same goes for its model.
- **Where the file really is:** when it is a link, or its folder is, the form shows "This is a link to <real path>". Saving in a
  project says "This adds a file to the project, for you to commit".
- **Duplicate** (Shipline's agents only) opens the review form filled in, with the name `<name>-copy`. The text is
  the app's own plugin copy, whose file paths work on this Mac. For that reason a duplicate is saved for all projects only, not into one.
- **Delete** confirms with the checkpoints that use it and, for a link, what happens to the original. A skill moves its whole
  folder to the Trash; a linked skill moves only the link. A linked agent file moves only the link.
  An agent in a linked folder moves the real file, and the dialog says so. The path sent to the Trash is always the one under
  `agents/` or `skills/`, never the resolved one.
  - Order: check the hash, move to the Trash, then write the cleaned `config.yml` with the existing save code: an agent goes back to
    Shipline's with its model cleared, a custom checkpoint's worker becomes Claude with its
    model cleared, a skill is removed. The cleaned config is built and validated **before** anything goes to the Trash.
  - A custom checkpoint left with nothing blocks the delete, and the dialog names it.
  - If the clean-up fails, the app says the file is in the Trash and which checkpoints still name it.
  - If another project or the personal folder has an item with the same name, the checkpoints are left alone.
  - Delete is off while the settings have unsaved changes: "Save or discard your changes first".
- **Trash:** `startServer` takes an optional `trash(file)`. The server runs in Electron's utility process, so `server-host.mjs` asks
  the main process over its message port, and `main.mjs` calls `shell.trashItem`. The page never sends a path. Without `trash`
  (the dev browser) `GET /api/machine/agents` returns `canDelete: false` and Delete is hidden.
- Editing and deleting never touch a task in progress. A deleted agent there falls back as `stage.mjs` already does.

### 7. Drafting

- One `claude -p` run: Sonnet, no tools, no MCP servers, no saved session, an empty app-owned folder as its working folder, and the
  description on stdin. New `draftArgs()` in `claude.mjs`.
- `--safe-mode` keeps out hooks, plugins and CLAUDE.md, and `--disable-slash-commands` keeps a description starting with `/` from being
  run. The description goes inside a fixed prompt, between markers. A Claude Code that doesn't know these flags gives the normal
  failure message, with Write it myself.
- The description is 10 to 2,000 characters. One draft at a time (409 "A draft is already being written"). 90 seconds at most.
  Cancel, closing the dialog or closing the app stops the run.
- The answer must be one JSON object; it is checked against the limits in Decision 6. An invalid or used name is still shown, with
  its error at the field.
- Tools and model come from the form, never from the draft.
- On failure the description is kept, with Try again and **Write it myself**, which opens the empty form. Messages: Claude isn't
  available, signed out, usage limit reached, took too long, unreadable answer.

### 8. The library page (4C-6)

- Two tabs, Agents and Skills. Each agent lists the checkpoints it works at and its skills there; each skill lists who uses it and
  where, or "Not used yet" with Add to a checkpoint.
- "Used at" is worked out in the UI from the saved settings, with one shared helper in `flow.ts`.
- Add to a checkpoint asks which worker, then opens the Steps tab with the skill added and unsaved.
- Empty: "You have no skills of your own yet" with New skill. Load error: today's message with Retry.

### 9. Where else it shows

- `modelsView` in `tasks.mjs` is unchanged (nothing shows it today, and `chat` there already means "Same as chat"). The task view
  gets the worker's name with its skills, so the panel can say "Claude".
- The `machine-agents` query is refreshed after every create, edit and delete.
- The task panel shows a custom step's agent and skills, as today, and for a built-in step the workers that have skills
  ("Builder: api-conventions").
- A committed repo reads the same `steps:` keys. The workflow export copies the settings; personal skills and agents aren't
  exported, as today.

## Files to touch

**Create**

- `packages/cli/src/ui/library.mjs` (create) - the four routes, name and path checks, front matter editing, drafting run
- `packages/cli/test/ui/library.test.mjs` (create) - its tests
- `packages/ui/src/pages/settings/checkpoint-path.tsx` (create) - the path on the left
- `packages/ui/src/pages/settings/checkpoint-detail.tsx` (create) - the chosen checkpoint, workers, reviews and helpers
- `packages/ui/src/pages/settings/worker-pickers.tsx` (create) - Add skill and Change dialogs
- `packages/ui/src/pages/settings/library-editor.tsx` (create) - describe, drafting, review, edit and delete dialogs

**Modify**

- `packages/cli/templates/shipline/bin/lib.mjs` (modify) - worker keys, `chat`, `verify` reading, `manifest.skills`
- `packages/cli/templates/shipline/bin/stage.mjs` (modify) - skills on each worker's line, Claude as worker
- `packages/cli/templates/shipline/config.yml` (modify) - comments for the new keys
- `packages/cli/templates/claude/skills/shipline-workflow/SKILL.md` (modify) - workers and skills
- `packages/cli/templates/claude/skills/shipline-workflow/rules.md` (modify) - skill files for agents and reviewers
- `packages/cli/templates/claude/skills/shipline-workflow/contracts/*.md` (modify) - one line: skills are read first, the contract
  wins; the "only" line in `plan-review.md` and `review.md`
- `packages/cli/templates/claude/agents/reviewer.md`, `plan-reviewer.md`, `security-reviewer.md` (modify) - may be given skill files
- `packages/cli/templates/claude/skills/shipline-setup/SKILL.md` (modify) - the worker keys
- `packages/cli/src/setup-schema.mjs` (modify) - `chat` with a model
- `packages/cli/src/machine.mjs` (modify) - `chatSettings()` and its clean-up
- `packages/cli/src/ui/projects.mjs`, `packages/cli/src/ui/chat.mjs` (modify) - pass the chat id, use the file, remove it at the end
- `packages/cli/src/ui/machine-routes.mjs` (modify) - `canDelete`, tools and link details in the lists
- `packages/cli/src/ui/agents-skills.mjs` (modify) - read `tools:` and whether an item is a link
- `packages/cli/src/ui/claude.mjs` (modify) - `draftArgs()`
- `packages/cli/src/ui/server.mjs` (modify) - mount the library routes, the `trash` option, stop a draft on close
- `packages/cli/src/ui/tasks.mjs` (modify) - `manifest.skills` and Claude as a worker in the task view
- `packages/cli/templates/claude/agents/builder.md` (modify) - drop the commit and PR part, which Claude does
- `packages/desktop/src/server-host.mjs`, `packages/desktop/src/main.mjs` (modify) - the Trash request
- `packages/ui/src/pages/settings/steps-editor.tsx` (modify) - becomes the 4C shell; old rows removed
- `packages/ui/src/pages/settings/settings-page.tsx` (modify) - full width for Steps and the library, the route, unsaved state
- `packages/ui/src/pages/setup/agents-skills.tsx` (modify) - the library
- `packages/ui/src/components/task-panel.tsx` (modify) - skills per worker
- `packages/ui/src/lib/flow.ts`, `types.ts`, `api.ts`, `routes.ts`, and `packages/ui/src/app.tsx` (modify) - keys (also `RESERVED_IDS`), labels, calls
- `packages/cli/test/flow.test.mjs`, `steps.test.mjs`, `agents.test.mjs`, `machine.test.mjs`, `setup-schema.test.mjs`,
  `test/ui/machine-routes.test.mjs`, `test/ui/setup.test.mjs`, `test/ui/workflow-export.test.mjs` (modify) - the new behaviour
- `packages/desktop/CHANGELOG.md` (modify, docs) - the 4.2.0 entry

- `packages/cli/src/known-hashes.json` (modify, generated) - only by `node packages/cli/scripts/hash-templates.mjs`, which adds the new
  template hashes, and by removing the outdated, unreleased 4.2.0 hash of each changed template (the test allows one per version).
  Hashes of released versions never change.

`packages/cli/test/fixtures/**` doesn't change.

## Edge cases

- **Two items with one name:** the personal skill wins over the repo's (Decision 3). The library shows both with their place.
- **A skill deleted outside the app:** its chip says "Not found" and can be removed.
- **Two windows saving:** the existing hash check answers 409 and the page offers to reload.
- **A folder that can't be written:** the form stays open with the reason; nothing half-written is left (write to a temporary file,
  then rename at the real location).
- **Development installs of 4.2.0** keep their old `rules.md`, because rules are only migrated from older versions. Before the real run,
  the changed lines are applied by hand to this Mac's machine `rules.md`, after showing the user the difference. Released users come
  from 4.1.0 and get the new text.
- **CLAUDE_CONFIG_DIR** is respected everywhere, as in `personalDir()`.

## Security

- **Assets and data:** agent and skill files are instructions Claude follows, and an agent's `tools` decide what it may do on the
  Mac. Descriptions typed for a draft go to Claude on the user's own account and are never logged.
- **Roles:** the person at the Mac may do everything. A paired phone may read names and descriptions and change `steps:`; it can't
  read file text, draft, write or delete.
- **Ownership rules:** a write or delete is allowed only for `<personal folder>/agents/<name>.md`, `<personal folder>/skills/<name>`
  and the same two under a registered project's `.claude`. Paths are built on the server from `kind`, `scope` and `name`; no route
  accepts a path. For a project, the real path must stay inside the project, else the write is refused. A personal link may point
  elsewhere, because the user made it, and the form shows where.
- **Entry points:** the four library routes: laptop only, behind the server's existing token, Host and Origin checks. The Trash
  message: only the server process sends it, over its private port; `main.mjs` also checks the file is absolute and ends in
  `/agents/<name>.md` or `/skills/<name>`.
- **Secrets:** none added.
- **Abuse cases and limits:** the size, length, time and one-at-a-time limits above. Names are an allowlist pattern. Front matter
  values are quoted, so a description can't add a `tools:` line. The read rules name single skill folders, never all of
  `~/.claude`. No rule is written when the folder
  or its real path holds a character that means something in a rule (`* ? [ ] ( ) { } !`), or when the real path is the home folder
  or a parent of it; Claude Code then asks.
- **LLM risks:** the draft run has no tools. Its answer is shown as plain text, validated, and saved only after the user presses
  Save. It can't choose tools or a model. A project's skill is that project's own content, as today.
- **Acceptance checks:** a phone gets 403 on all four routes; `../x`, an absolute path and an unknown project are refused; a project
  link that points outside is refused; a description with a line break or `tools:` can't change the front matter; a skill that
  wasn't chosen has no read rule; a repo's skill with the name of a chosen personal one isn't used.

**Residual risk:** an agent with "Can run commands" can do what Claude can do in that chat. The form says so next to the box.

## Verification

1. **Automated:** the full test suite, type check, format check and build; the accessibility check on every new screen and dialog,
   light and dark, desktop and phone, with 0 violations.
2. **Tests that must fail on the old code:** a skill chosen for Build is on the builder's line;
   `plan` skills go to Claude and `planner` skills to the Planner; an agent without Read gets none, the researcher at a custom checkpoint included; a missing agent gives the Claude wording; one chosen for the reviewer isn't on
   QA's; `verify` is read for both; `chat` works for Plan and Build and is refused elsewhere; an old manifest still prints its skills;
   Plan review with a skill has no "nothing else" left in its text.
3. **Write tests** use temporary folders and a temporary `CLAUDE_CONFIG_DIR`, never the real `~/.claude`.
   Read rules: terminal toggle on and off, a worktree, a hand-edited config, an unfinished task with a skill no longer in Settings,
   and a `../` name in a manifest, which gets no rule.
   Editing: a 600-character, a `>-` and a `|` description survive a text-only edit byte for byte.
4. **Real run,** on a throwaway project with a temporary skill that asks the builder to add a specific comment, in default permission
   mode: the subagent's transcript shows it read the file, no prompt appeared, and the comment is in the code. Repeated with the
   skill as a link, with Claude as the Build worker, and with the terminal toggle on.
   One more run gives the reviewer a skill, and one gives Claude a skill for the interview. The temporary skill is removed afterwards.
5. **By hand in the built app:** create a skill and an agent from a description, edit one, delete one in use and find it in the Trash, delete a
   throwaway linked skill and check that the original is still there,
   try it all on the phone.

## Order of work

1. Settings, manifest and `stage.mjs`, with tests. 2. Read rules and the real run (step 4 above): stop and tell the user if a skill
doesn't reach the agent. 3. Library routes and the Trash. 4. The Steps tab and pickers. 5. The library page. 6. The hash script, checks and
changelog.

## Alternatives considered

- **Skills belong to a step** (today): a step can have several workers, so nobody can tell who gets the skill.
- **Skills belong to an agent everywhere:** leaves out checkpoints Claude does itself, and gives the reviewer a skill at every step.
- **Give Shipline's agents the Skill tool:** it would offer them every installed skill, not only the chosen ones, and the user's own
  agents would still depend on their own `tools:` line.
- **Paste the skill's text into the output of `stage.mjs`:** long skills would fill the main chat on every step, and files next to
  `SKILL.md` would be out of reach.
- **Allow reading all of `~/.claude/skills`:** simpler, but opens skills nobody chose.

## Assumptions

- Claude Code applies the allow rules of the `--settings` file to subagents as it does to the main chat. The test on 2026-12-23 covered
  a main run only; step 2 of the order of work checks it with a real subagent.
- 4.2.0 is unreleased, so the only settings with the key `verify` are on development builds.
- The main chat follows the printed line and passes the skill paths on, as it does for the contracts today.

## Rollout and rollback

Ships with 4.2.0; no switch. 4.1.0 ignores `steps:`, so going back only loses the customization. Files the user created stay in
`~/.claude` and work in plain Claude Code. A deleted file is restored from the Trash.

## Open questions

None. `claude --help` lists `--tools ""` as "none", so the draft run has no tools at all.

## Changes while building

- **Phone:** choosing agents and skills on a paired phone is left for a later release (decided by the user, 2026-12-23). A phone can't
  open the app's Settings pages at all today. The pages already hide every write action there, and the server refuses them.
- **Page code limit:** `packages/cli/scripts/check-ui.mjs` goes from 400 to 450 KB (decided by the user).
- **Drag and drop:** `@dnd-kit/*` is removed from `packages/ui`; nothing uses it any more.

## Review log

Independent review, round 1: changes needed (6 majors, 4 minors).

| ID | Severity | Finding | Response |
|---|---|---|---|
| R1-1 | major | With the terminal toggle on, app chats don't get the machine settings, so no read rules | Fixed: per-chat settings file, rules only when the toggle is on (Decision 3) |
| R1-2 | major | Rules refreshed only on save and app start, from current settings only | Fixed: worked out at each chat start, from settings and unfinished tasks (Decision 3) |
| R1-3 | major | "Repo skill wins" is not what `stage.mjs` or Claude Code does, and lets a repo replace a chosen skill | Fixed: personal first (Decision 3, Edge cases, Security) |
| R1-4 | major | Editing could cut or refuse existing long descriptions | Fixed: full read, unchanged lines untouched, limit on changed ones only (Decision 6) |
| R1-5 | major | Duplicate has no route for the text, and its paths depend on the copy | Fixed: `scope: shipline` read, plugin copy, saved for all projects only (Decision 6) |
| R1-6 | major | `known-hashes.json` must change | Fixed: generated by the hash script (Files, Order of work) |
| R1-7 | minor | The strictest "only" texts weren't named | Fixed: named in Decision 3, with a test |
| R1-8 | minor | Claude gets names only; contract not mentioned for `plan: chat` | Fixed: paths for Claude too, contract kept (Decision 3) |
| R1-9 | minor | Deleting a link isn't tested; single linked agent undefined | Fixed: Decision 6 and Verification 5 |
| R1-10 | minor | Character check on the wrong part | Fixed: whole folder and real path (Security) |

Round 2, same reviewer: all ten resolved; verdict `minor only`.

| ID | Severity | Finding | Response |
|---|---|---|---|
| R2-1 | minor | The hash script only adds, so a second 4.2.0 hash would fail the test | Fixed: remove the outdated unreleased hash (Files) |
| R2-2 | minor | Skill names from a manifest weren't validated before becoming read rules | Fixed: name and folder check, with a test (Decision 3) |

Fresh review, round 1 (new reviewer, plan without this log): changes needed (2 majors, 7 minors).

| ID | Severity | Finding | Response |
|---|---|---|---|
| F1-1 | major | Skills at Plan would move from the chat to the Planner, which can't ask questions; the user has three such skills there | The user decided: show both workers. `plan` stays Claude's, `planner` is new (Decisions 1 to 4) |
| F1-2 | major | Skills kept when the new worker can't read files | Fixed: left out by `stage.mjs`, marked in the app, said before confirming (Decisions 3 and 4) |
| F1-3 | minor | Delete clean-up could leave an invalid model on a custom step | Fixed: cleared, and validated before the Trash (Decision 6) |
| F1-4 | minor | The "needs one of three" check would block unrelated saves | Fixed: only the Steps form refuses (Decision 1) |
| F1-5 | minor | A project skill hidden by a personal one of the same name | Fixed: off in the picker, clearer hint (Decision 5) |
| F1-6 | minor | Development installs keep the old `rules.md` | Fixed: Edge cases, Verification 4 |
| F1-7 | minor | Delivery undefined when the agent is missing | Fixed: Decision 3 |
| F1-8 | minor | Task panel shows the wrong model for Claude | Fixed: Decision 9 |
| F1-9 | minor | The draft run could load hooks or run a slash command | Fixed: flags and a fixed prompt (Decision 7) |
| dropped | minor | `builder.md` commit mode; stale agents list | Fixed: Files, Decision 9 |
| dropped | minor | Delete dialog ignores a committed repo's own config | Deferred: the app's chats use the machine settings |

Fresh review, round 2: all resolved (F1-8 was partly mistaken: nothing shows a task's models today); verdict `minor only`.

| ID | Severity | Finding | Response |
|---|---|---|---|
| F2-1 | minor | The Read check named only the user's own agents, not the researcher, and no file order | Fixed: Decision 3, with a test |
| F2-2 | minor | `chat` would mean two things in `modelsView` | Fixed: left alone, worker's name returned with its skills (Decision 9) |
