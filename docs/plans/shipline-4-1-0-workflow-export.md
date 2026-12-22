# Shipline 4.1.0: commit the workflow to a repo (export for teammates)

**Status:** Approved (2026-12-17)
**Release:** the desktop app 4.1.0.
**Build order:** fourth of the five 4.1.0 plans. It needs `shipline-4-1-0-app-separation.md`, because committed hooks
must step aside in app chats.

## Problem & Goal

In the app, the workflow (stages, rules, agents, skills, hooks) lives on the machine, and nothing is written into the
repo. Teammates who use Claude Code in a terminal don't get it. The user wants to be able to commit the workflow to a
repo: from a button in the chat header, or by asking Claude.

It is an **export for teammates**. The app keeps using its own machine setup for that repo, and the committed copy's
hooks step aside in app chats. Committing happens through a **branch and a pull request**, after a preview.

**Success:**
- From a chat in an app repo, "Commit workflow to repo" shows the files it will write.
- Confirming it creates branch `shipline/workflow`, commits, pushes and opens a PR.
- A teammate who checks out that branch and runs `claude` in a terminal gets the workflow (hooks, skills, agents, rules).
- The user's own checkout is not touched.

## Scope

**In:**
- The header action.
- A tool Claude can call to open the same preview.
- The preview dialog.
- Writing the files from the machine setup.
- The branch, commit, push and PR.
- Updating an older committed copy through the same flow (the "Update it" notice from the separation plan).

**Out:**
- Editing or customising the workflow; that comes later.
- Committing to the current branch.
- Repos without a remote: the flow stops after the local branch.
- GitLab and Bitbucket PRs; GitHub only, via gh.
- Removing a committed workflow.

## Behavior

### Entry points

- **Chat header:** the project menu in the chat header (desktop app, repo chats, not folderless) gets "Commit workflow to
  repo…".
- **Claude:** a new relay tool, `commit_workflow`, is listed for app repo chats through the existing approval relay, like
  `request_project`. When Claude calls it, the same preview opens as a card in the decision dock. The tool returns
  "created PR <url>", "cancelled" or the error. The machine system prompt mentions it: "If the user wants teammates to get
  this workflow, call commit_workflow."

### What gets written

The files the CLI's install writes (`packages/cli/src/install.mjs` `planInstall`/`applyInstall`), with the user's machine
setup in place of the templates' defaults:

- **`.shipline/bin/*.mjs`:** `lib`, `stage`, `guard`, `session-start`, `prompt-submit`, `record-answer` and `run-hook`, from
  the templates (the committed form, not the machine-rendered form).
- **`.shipline/config.yml`:** the machine `config.yml` (Workflow settings), with this repo's commands (test, lint, build,
  dev from the machine repo data) filled into `commands`.
- **`.claude/skills/shipline-workflow/rules.md`:** the user's machine `rules.md`.
- **`.claude/skills/shipline-workflow/SKILL.md`, `.claude/skills/shipline-setup/SKILL.md`, `.claude/agents/*.md`:** from
  the templates, under the same rules as install. wireframe-proposer is only included with a UI, and an agent file the
  repo already has under that name is kept and recorded as excluded.
- **`.claude/settings.json`:** the hooks and allow rules merged in, as install does. An invalid existing file stops the
  export with "`.claude/settings.json` isn't valid JSON; fix it first."
- **`CLAUDE.md`:** the Shipline block appended, or created.
- **`.shipline/bin/VERSION`:** written last.

Not done, unlike the CLI's install:
- No task store is created.
- The repo is not registered in any registry.
- The app's own data is not changed.

### When the repo already has a committed workflow

- **None:** the export is an install.
- **An older or same version:** the export updates it as `upgrade` would (`packages/cli/src/upgrade.mjs`):
  - Shipline's own files are replaced.
  - `config.yml` and `rules.md` are kept as the repo has them, unless the user ticks "Replace config.yml and rules.md
    with the app's" in the preview.
  - Edited agent files are kept, with a note.
- **A partial install** (some files, no VERSION): refused, listing what's there: "This repo has part of a Shipline setup;
  remove these files first."
- **Collisions** (a file to create already exists and isn't Shipline's): refused, listing them.

### The preview

A dialog with the title "Commit the workflow to <repo>" shows:

1. The base branch: the repo's default branch, from `origin/HEAD`, or else `main`/`master`.
2. The new branch, `shipline/workflow`.
3. The files, each marked create or update, with an expandable diff for `settings.json`, `CLAUDE.md`, `config.yml` and
   `rules.md`.
4. When updating, the "Replace config.yml and rules.md" checkbox.
5. The buttons **Create pull request** and **Cancel**.

Refusals show in the dialog in place of the file list.

### Creating the branch and the PR

The user's checkout and working tree are never touched. The work happens in a temporary worktree:

1. `git fetch origin <base>`. When it fails, the dialog shows "Couldn't reach the remote" and offers Try again.
2. `git worktree add <app temp>/export-<id> -b shipline/workflow origin/<base>`.
   - If a local branch `shipline/workflow` exists, it is refused with "A shipline/workflow branch already exists," and
     an **Open pull request** link when one is open (`gh pr view shipline/workflow`).
3. Write the files, then `git add` them and commit "Add the Shipline workflow", or "Update the Shipline workflow" when
   updating, using the user's git identity.
4. `git push -u origin shipline/workflow`.
5. `gh pr create --base <base> --head shipline/workflow --title "<the commit message>" --body <a short body>`. The body
   says what the workflow is and how teammates use it: Claude Code in a terminal; the Shipline app is optional.
6. Remove the temporary worktree. On failure, remove the local branch too.
7. Show "Pull request opened" with the link.

**Failures:**
- **No remote:** the branch is kept locally. The dialog says: "The branch shipline/workflow has the commit. This repo
  has no remote, so no pull request was opened."
- **Push refused:** the dialog shows the error and removes the branch.
- **gh not signed in, or no GitHub remote:** the branch is pushed. The dialog shows "Sign in to GitHub to open the pull
  request" with a button to Settings > Accounts & tools, and **Open pull request** retries step 5 only.

## Server

- `packages/cli/src/ui/workflow-export.mjs` (create):
  - `planExport(ctx)` returns `{ base, branch, mode: 'install'|'update', files: [{path, action, diff?}], refused?: {reason,
    message, paths?} }`. It only reads.
  - `runExport(ctx, {replaceConfig})` follows the steps above and returns `{ prUrl?, branch, pushed, stage, message }`.
  - Both reuse `planInstall`/`applyInstall` and the upgrade file logic with a "source" option for the machine
    `config.yml` and `rules.md`, applied in the temporary worktree.
- **Routes** (repo-scoped, desktop only, laptop-only like Create a project):
  - `GET /api/workflow-export` gives the plan.
  - `POST /api/workflow-export {replaceConfig}` runs it.
  - `POST /api/workflow-export/pr` retries the PR only.
  - Only one run per repo at a time; a second gets 409 `export-running`.
- **The relay tool** `commit_workflow`: added to the relay's tool list for app repo chats (`relay.mjs`,
  `SHIPLINE_UI_RELAY_TOOLS`). Its card kind is `workflow-export`, and the card runs the same routes.

## Files to Touch

- `packages/cli/src/ui/workflow-export.mjs`: create. Plan and run.
- `packages/cli/src/install.mjs`: modify. A source option for `config.yml` and `rules.md`, and an option to skip the
  store and the registry.
- `packages/cli/src/upgrade.mjs`: modify. Reusable update planning for the export, with the source option.
- `packages/cli/src/ui/projects.mjs` or a new routes file: modify. The three routes, mounted for machine repos in the
  app.
- `packages/cli/src/ui/relay.mjs`, `packages/cli/src/ui/prompts.mjs`: modify. The `commit_workflow` tool and its card
  kind.
- `packages/cli/src/machine.mjs`: modify. The system-prompt line.
- `packages/ui/src/pages/chat/workflow-export-dialog.tsx`: create. The preview and result dialog, also used by the card.
- `packages/ui/src/pages/chat/chat-top-bar.tsx`: modify. The menu item.
- `packages/ui/src/pages/chat/decision-dock.tsx`: modify. The `workflow-export` card opens the dialog.
- `packages/ui/src/pages/chat/notices.tsx`: modify. "Update it" on the older-install notice opens the dialog.
- `packages/ui/src/lib/api.ts`, `packages/ui/src/lib/types.ts`: modify.
- `packages/cli/test/ui/workflow-export.test.mjs`: create.
  - Plan for a clean repo, an older install, a partial install and a collision.
  - Run against a local bare remote: the branch is pushed, the user's checkout is unchanged, and the files match the
    machine config and rules.
  - No remote.
  - gh missing: the branch is pushed and the PR retry works with the fake gh.
  - Branch exists.
  - A concurrent run gets 409.
- `packages/cli/test/fixtures/fake-gh.mjs`: modify. `pr create` and `pr view` for the branch.

## Edge cases

- **The repo's default branch can't be found** (no `origin/HEAD`, no main or master): the dialog asks the user to pick
  one of the remote branches.
- **A huge repo:** a worktree checkout of the base can take a while. The dialog shows progress: Fetching, Preparing,
  Committing, Pushing, Opening pull request.
- **The machine config has a dev command saved for this repo:** it goes into `commands.dev`.
- **Uncommitted changes in the user's checkout:** irrelevant, since the work happens in a separate worktree.

## Constraints

- The user's checkout, branch and working tree are never changed.
- Laptop-only: a paired phone gets 403 `laptop-only`.
- No new dependencies. gh is already set up through Accounts & tools.

## Verification

- **Automated:** the new tests, `pnpm test:cli`, the UI `tsc` and `pnpm format:check`.
- **Manual:** export from a real app repo with a GitHub remote. Check the PR's files, check out the branch in a
  terminal and run `claude`, and check the hooks fire and the skill is listed. In the app, a chat in that repo still runs
  the app's hooks only once.

## Open Questions

- None. `commit_workflow` and "Commit workflow to repo…" were approved with the plan.
