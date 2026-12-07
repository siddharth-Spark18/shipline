# Shipline 3.0.0 (part 3): parallel chats in worktrees, the review panel, polished options and WCAG 2.1 AA

**Status:** Approved

**Release:** part of 3.0.0, on `release/3-0-0` in PR #24, with one publish. It builds on part 1 ([standard
path](shipline-3-0-0-standard-path.md)) and part 2 ([chat redesign and ticket picker](shipline-3-0-0-chat-redesign-ticket-picker.md)).
INTERFACE stays 3; the hooks are untouched.

## Problem & Goal

Four problems, all from using the 3.0.0 UI:
1. **Only one chat per project.** Starting a second chat throws you back into the active one, because two Claudes
   editing one checkout overwrite each other. This is enforced by `preflight` in `chat-routes.mjs` (409
   `chat-active`).
2. **Documents and diffs open in small modals.** They're hard to read, and a plan waiting for approval isn't put in
   front of you.
3. **The option lists for permissions and questions look heavy and unpolished,** and so do the … menu and Setup forms.
4. **No real accessibility.**

**Goal:**
- Run several chats in one project at once. Every chat after the first gets its own git worktree, created
  automatically.
- Review documents, diffs and files in a wide, full-height right panel. It grows out of the task card, like ChatGPT's
  canvas or Claude desktop's artifacts, and opens by itself when something waits for your review.
- Compact, keyboard-friendly option rows.
- The whole UI meets WCAG 2.1 AA, checked automatically.

**Success:**
- With chat A running, New chat starts chat B in `code-reviewer.worktrees/chat-ab12cd` within seconds. B builds and
  tests without touching A's files.
- When Claude asks for plan approval, the panel opens on `plan.md` with Approve / Not yet at its foot, and
  keyboard focus stays where it was.
- `pnpm a11y` passes for every page and state it covers, and a VoiceOver and keyboard-only pass of the main flows
  succeeds.

## Scope

### In

**A. Parallel chats in worktrees**

1. **When.**
   - The first chat in a project uses the checkout, as today.
   - A new chat started while another chat is active in that checkout gets its own worktree. It's automatic, and New
     chat shows a note while another chat is active: "Another chat is working in this folder. This one gets its own
     worktree (a new branch from main)." The note also gives the count: "2 chats are active in code-reviewer".
   - There is no limit on parallel chats.
2. **Creation** (UI server, `worktrees.mjs`), when `POST /api/chats` hits an active chat:
   - **Preconditions:**
     - `.shipline/config.yml` must be committed on the **same ref the worktree is created from**: `origin/<default>`
       after the fetch, or the local `<default>` when that is used (`git cat-file -e <ref>:.shipline/config.yml`). If it isn't, the server answers 409
       `worktree-no-shipline`: "Commit Shipline to main first so worktree chats get its hooks." No chat starts, and the
       toast offers to go to the active chat.
     - git must be available, and the checkout must not be a bare repo.
   - **Branch:** `git fetch origin <default>` (10 s timeout, best effort). Then
     `git worktree add -b chat/<6 hex> <path> origin/<default>`, falling back to local `<default>` when there's no
     remote or the fetch fails. The default branch is resolved as the hooks already do it (`defaultBranches`).
   - **Path:** a sibling folder of the main checkout, `<parent dir>/<repo name>.worktrees/chat-<6 hex>`. The folder is
     created if missing.
   - **Copy:** untracked `.env`, `.env.local` and `.env.*` from the main checkout's root, never anything else. The
     names copied are listed in the chat's first notice.
   - **Register:** the worktree is registered in the project registry, so the existing per-root project context serves
     it: Changes, PR, editor, commands and tasks all target its root with no other change. The registry entry gains
     `worktreeOf: <main project id>` and `chatWorktree: { chatId, branch, createdAt }`. The store is shared through
     the existing group key.
   - **Start:** the chat is started in the worktree's context. The response is `{ id, repoId }`, with `repoId` being
     the worktree's project, and the client selects it.
   - **Lifecycle** (owned by `projects.mjs`; `worktrees.mjs` holds the git and registry work):
     1. In `chat-routes.mjs`, `preflight` sees an active chat. It calls `ctx.startWorktreeChat(body)`, a function the
        projects module puts on every repo context in `baseContext`.
     2. `startWorktreeChat` calls `worktrees.createChatWorktree(mainRoot)`, which checks, creates, copies and registers
        the worktree, and returns `{ root, id, branch }`.
     3. It then calls `contextFor(id)`, which builds a normal repo context exactly as for any registered repo: its own
        `repo`, `chats` (so its own `activeId` and `liveLock`), watchers, tasks and SSE events tagged with its repoId.
     4. It starts the chat through that context's chat manager, using the same code path as `POST /api/chats` there,
        with the note prepended.
     5. It returns `{ id, repoId }`.
   - **Working folder:** the chat's process runs with `cwd` set to the worktree root. `chat.mjs` already spawns with
     the context's root, so its hooks, config and rules come from the worktree's committed `.shipline/` and `.claude/`.
   - **Failure:** if any step after the folder is created fails, the worktree is rolled back, as described below.
   - **First message:** one line is prepended to your first message (`--append-system-prompt` is forbidden in UI
     chats): "(Shipline: this chat runs in a fresh git worktree at <path> on branch chat/ab12cd; install dependencies
     before running commands.)". Your text follows it unchanged.
   - **Progress:** the composer shows "Creating a worktree…" while the request runs; creation takes about 2–10 s.
   - **On failure** (git error, path exists, disk), the server answers 500 `worktree-failed` with git's message. Any
     half-made worktree is removed (`git worktree remove --force`, then the branch is deleted if it was created).
3. **The task branch.** No new code is needed. The Build rule in `rules.md` already says to create the suggested
   branch before editing source, and the first-message note says "you're on chat/<id>". So Claude runs
   `git switch -c {type}/{key}-{slug}` from `chat/<id>` as usual, and the worktree ends on the task branch.
4. **Sidebar and pickers.**
   - Worktree chats are listed under their main project like any other chat, with their branch and a small
     **worktree** badge (an icon plus the word "worktree", with a tooltip giving the folder path).
   - Worktree projects are hidden from the project picker, the All projects page and the Overview project cards; their
     chats and tasks count toward the main project.
   - Health has a **Worktrees** section listing each chat worktree (branch, path, disk use, its chat's state), with
     **Remove**.
5. **Cleanup.**
   - Ending a worktree chat (End chat) asks, in the same dialog: "Also remove its worktree?" The checkbox is on when
     it's safe, meaning one of:
     - no uncommitted changes and the branch is merged into the default branch;
     - no uncommitted changes and the branch is pushed with no unpushed commits;
     - no changes at all.

     Otherwise the checkbox is off, with the reason shown ("3 uncommitted files" or "2 commits not pushed"); you can
     still tick it, and you are warned again.
   - **The safety check** runs on whatever branch the worktree has checked out (its HEAD), using these commands:
     1. **Clean:** `git status --porcelain` prints nothing.
     2. **Merged:** `git merge-base --is-ancestor HEAD origin/<default>` succeeds, or, with no remote, the same against
        the local `<default>`.
     3. **Pushed:** HEAD has an upstream and `git rev-list @{u}..HEAD` prints nothing.

     It's **safe** when 1 holds and either 2 or 3 holds. A worktree with no commits beyond its start point and nothing
     uncommitted is safe too, because it's merged by definition.
   - **The `chat/<id>` branch** is deleted after removal only with `git branch -d chat/<id>`, never `-D`. git refuses
     an unmerged branch, and the refusal is reported quietly in the result. It's deleted only when no other worktree
     has it checked out (`git worktree list --porcelain`). **The task branch is never deleted.**
   - Removal runs `git worktree remove` (with `--force` only after that warning), deletes the `chat/<id>` branch if
     unused, unregisters the project and removes the empty `.worktrees` folder.
   - The Health **Remove** button follows the same rules.
   - A worktree whose folder was deleted by hand is pruned from the registry (`git worktree prune`) the next time
     Health or the project list loads.
6. **Locks.** Each worktree has its own root, so it has its own `liveLock` and its own `activeId`. The one-chat rule
   stays per root (per checkout or worktree). `preflight` returns 409 `chat-active` only when worktree creation isn't
   possible, and the client keeps today's "switched to it" behaviour for that.

**B. The review panel** (the task card grows into it)

7. **One right section, two sizes.**
   - **Compact:** today's floating tabbed card (Task | Changes | Documents).
   - **Expanded:** opening an item expands the card to full height. The chat column narrows to the left and the panel
     takes about 55% of the window.
     - A drag handle resizes it, between 35% and 75%. The width is remembered per browser in localStorage, and the
       handle is keyboard-operable with the arrow keys.
     - A **full width** toggle hides the chat.
     - The header keeps the tabs as a slim row, plus **Back** (to compact) and **Close**.
     - Esc collapses: full width goes to expanded, and expanded goes to compact.
8. **What it shows.** These replace the modal file viewer and diff dialogs:
   - **Task documents:** `brief.md`, `plan.md` and `verification.md` as Markdown; `wireframes.html` in a sandboxed
     iframe (`sandbox="allow-scripts"`, no same-origin), served from the existing file route.
   - **Diffs:** a changed file's diff, with a unified / split toggle. The list of changed files sits beside or above
     it, with next and previous controls (`j`/`k` and buttons) to step through all changes.
   - **Any file:**
     - clicking a file path in Claude's text, or an Edit, Write or Read row in an activity group, opens that file;
     - if the file changed, it opens on its diff, with a "File" / "Diff" switch.

     The paths are those inside the repo root, resolved by the existing file route.
   - **Images:** attachments and image files at full size, with zoom-to-fit and 100%.
9. **Opening it by itself.** It opens on:
   - plan approval ("Approve this plan and start building?"), on `plan.md`;
   - "Ready to commit and raise the PR?", on the Changes diff;
   - `verification.md` being written;
   - `wireframes.html` being written.

   It never moves keyboard focus. It makes a polite live-region announcement ("Plan ready to review"). It doesn't
   reopen for the same item if you closed it.

   **Detection:**
   - **Questions.**
     - When `prompts.mjs` emits a pending AskUserQuestion prompt, it tags it with `fixed: 'plan' | 'commit'` if the
       question text equals one of `FIXED_QUESTIONS` in that repo's own vendored `lib.mjs`. The server already loads
       that file through `repo.mjs`.
     - If the repo's `lib.mjs` doesn't export `FIXED_QUESTIONS`, the packaged copy is used.
     - The UI only reads `fixed` and never compares the text itself.
   - **Documents** come from the task's `files` list in the tasks SSE. It already carries `{ name, size, mtime }`. A
     new `verification.md` or `wireframes.html`, or a newer `mtime`, triggers the open.
10. **The approval bar.**
    - While the plan question is pending and the panel shows `plan.md`, a bar at the panel's foot repeats the
      question with **Approve** and **Not yet**. Answering there answers the same pending prompt; it's one prompt
      shown in two places, and the composer card disappears after either answer.
    - **Not yet** focuses the composer, with "What should change in the plan?" as its placeholder.
    - The commit question gets the same bar on the Changes diff.
11. **Ask Claude about this.** Selecting text in a document, diff or file shows an **Ask Claude about this** button.
    It puts a quote into the composer: `> <selection>` plus the file name and line range, without sending. The panel
    is read-only: no editing.
12. **Phone.** The panel is a full-screen sheet with a back button. The approval bar sits at the bottom, and
    auto-open opens the sheet.

**C. Polished options**

13. **Permission prompts.**
    - Compact choice rows replace the tall filled buttons: Allow once, Allow for this chat, Always allow in this repo,
      Deny.
    - Each row has its number key hint (1–4) on the left, a muted one-line description, and the rule text
      (`Bash(npm test)`) on the right in mono.
    - Hover and selected rows are highlighted.
    - It's a radio-group pattern: arrow keys move, Enter or the number chooses, and Esc denies only when "Deny" is
      focused (no accidental denies).
    - The "Denied automatically in 23:03" countdown stays.
14. **Questions** (AskUserQuestion).
    - Single-select questions use the same compact rows. The recommended option is marked "Recommended", and the
      option's preview shows in a side panel on hover or focus, as today.
    - **Multi-select** questions use real checkboxes with a **Submit** button.
    - **Other** is an inline text field as the last row: typing selects it, and Enter submits.
15. **The … menu and Setup forms.**
    - **Menus:** each item has an icon, a label and its shortcut where one exists.
    - **Setup:** every field uses one layout: label, control, one line of help text, and an inline error under the
      control. Sections are cards with headings.
    - **Save bar:** a sticky bar at the bottom of Setup appears with unsaved changes ("2 unsaved changes · Discard ·
      Save").

**D. WCAG 2.1 AA, the whole UI**

16. **Pages:**
    - chat (transcript, activity groups, minimap, composer, chips, prompts, top bar, … menu);
    - the right card and panel (tabs, resize handle, approval bar);
    - the ticket picker;
    - New chat;
    - All projects / Overview;
    - Health;
    - Setup (all sections);
    - the install screen;
    - pairing;
    - the not-paired page;
    - the phone layouts of each.
17. **Requirements:**
    - everything is reachable and operable by keyboard alone, with a logical tab order and no traps (dialogs and
      sheets trap focus correctly and return it on close);
    - a visible focus ring with 3:1 contrast in every palette and theme;
    - a "Skip to chat" link;
    - landmarks (`nav`, `main`, `complementary` for the panel);
    - every icon button has an accessible name;
    - form fields have labels and their errors are linked (`aria-describedby`, `aria-invalid`);
    - live regions: a finished reply, the working line (throttled), a new prompt waiting ("Claude needs your answer"),
      the auto-opened panel, and toasts;
    - collapsibles use `aria-expanded`;
    - tabs, radio groups and menus follow the ARIA Authoring Practices patterns;
    - text contrast is at least 4.5:1, and 3:1 for large text and UI parts, in all five palettes, light and dark;
    - `prefers-reduced-motion` turns off the shimmer, the panel animation and smooth scrolling;
    - targets are at least 24×24 px;
    - the page works at 200% zoom and a 320 px width;
    - the status chips don't rely on colour alone (each has its text).
18. **Automated check:**
    - A `pnpm a11y` script (`scripts/a11y.mjs` at the repo root) builds the UI, starts the UI server on a scratch
      `SHIPLINE_HOME` with a fixture repo and the fake `claude`, and opens each page and state in headless Chromium.
    - It runs axe-core with the `wcag2a`, `wcag2aa`, `wcag21a` and `wcag21aa` tags, in light and dark, with the mocha
      palette plus one other.
    - It fails on any violation, printing the rule, the element and the page.
    - `playwright-core` and `axe-core` are added as root **devDependencies**. Chromium is located by
      `PLAYWRIGHT_CHROMIUM_PATH` or the playwright cache, and if none is found the script says how to install it.
    - CI runs it on the full Linux job, which installs Chromium with `npx playwright install chromium`.
18a. **How `pnpm a11y` reaches each state:**

   | State | How it's reached |
   | --- | --- |
   | New chat, with the ticket picker in each state | Direct URL; the fake `claude` in probe and fetch modes (`FAKE_CLAUDE_PROBE`, `FAKE_CLAUDE_FETCH`) for ok, empty, missing, needs-auth and error |
   | Chat with activity groups, the working line and the minimap | `FAKE_CLAUDE_SCRIPT=normal-turn` and `busy-turn` |
   | Permission prompt | `permission-turn` |
   | Question prompt (single, multi, Other) | `relay-ask`, plus a new `a11y-question-multi.jsonl` |
   | Plan approval (panel auto-open plus the approval bar) | New `a11y-plan-approval.jsonl`, asking the fixed plan question, with a seeded task folder |
   | Commit approval (diff in the panel) | New `a11y-commit-approval.jsonl`, plus an uncommitted change in the fixture repo |
   | Panel expanded, full width, the file and image views, and wireframes | Clicks on the seeded task's documents (`plan.md`, `verification.md`, `wireframes.html`), a changed file and an image attachment |
   | Worktree chat in the sidebar and the End-chat dialog | A second chat started while the first runs (the fixture repo has Shipline committed on main) |
   | All projects, Overview, Health (with a worktree listed), Setup (every section, with a validation error shown) | Direct URLs; one invalid field typed |
   | Install screen | A direct URL handing off a scratch folder without Shipline |
   | Pairing and not-paired | Their URLs with remote access off |
   | Phone | Each of the above that has a phone layout, at a 390×844 viewport |

   Each state runs in light and dark, with the mocha palette plus one other.

19. **Manual pass:** a documented checklist in `docs/accessibility.md`: a keyboard-only run through New chat → answer a
    question → approve a plan in the panel → review a diff → end the chat, plus a VoiceOver run of the same flow. The
    builder records the results.

### Out

- The sandboxed live-review environment (parked; see the 3.1.0 run-app plan).
- Editing documents in the panel.
- Merging, or moving changes, between worktrees; PRs from worktree chats work as from any branch.
- Worktrees for the first chat in a project, or chats started from a terminal.
- Automatic dependency installs in new worktrees, and copying anything other than `.env*`.
- A full Setup restructure (only consistent fields, help text, errors and a Save bar).
- WCAG AAA, and certifying third-party content (rendered Markdown and wireframes are checked as rendered, but not
  rewritten).

## Surface Area

- **UI server:** a worktree module, chat start, ending a chat, the project registry fields, project listing and
  filtering, Health worktrees, file routes (wireframes in an iframe, any file in the repo root as today).
- **UI:** the chat page, sidebar, New chat, the right card turned card-plus-panel, file viewer, diff view, image viewer,
  permission and question cards, the … menu, Setup forms, Health, and a11y across every page.
- **Registry** (`$SHIPLINE_HOME/projects.json`): entries gain the optional `worktreeOf` and `chatWorktree`. Old entries
  are unaffected, and old servers ignore the new keys.
- **API:**
  - `POST /api/chats` (per repo): when a chat is active and a worktree can be made, the response is `{ id, repoId }`
    with the worktree's repoId (today it's `{ id }`). New error codes: `worktree-no-shipline` (409) and
    `worktree-failed` (500).
  - `GET /api/chats/new-info` (per repo, new): `{ activeChats: number, worktreeWillBeCreated: boolean, base: string,
    copies: string[] }`, for the New chat note.
  - `POST /api/chats/:id/stop` gains an optional body `{ removeWorktree: boolean, force?: boolean }`. Its response adds
    `worktree: { removed: boolean, reason?: string }`.
  - `GET /api/worktrees` (global, new): `[{ repoId, mainRepoId, path, branch, chatId, chatStatus, diskBytes, safe:
    boolean, reason?: string }]`.
  - `DELETE /api/worktrees/:repoId` (global, new): `{ force?: boolean }` → `{ removed, reason? }`.
  - `GET /api/projects` and `GET /api/chats` (global): projects gain `worktreeOf` and `branch`. The project list used
    by the pickers filters out worktree projects, while chats keep their own `repoId` and gain `mainRepoId`.
- **Prompts:** answering from the panel uses the existing `POST /api/prompts/:id`, with no change.
- **Root `package.json`:** the `a11y` script, and the devDependencies `playwright-core` and `axe-core`.

## Files to Touch

### UI server

- `packages/cli/src/ui/worktrees.mjs`: **create.**
  - `canCreate` (the Shipline-committed check);
  - `createChatWorktree` (fetch, `worktree add`, `.env*` copy, register, rollback);
  - `removeChatWorktree` (the safety check, `remove`, branch delete, unregister, empty folder removal);
  - `listChatWorktrees` (with disk use and the safety check);
  - `pruneMissing`;
  - the routes `GET /api/worktrees` and `DELETE /api/worktrees/:repoId`.
- `packages/cli/src/ui/chat-routes.mjs`: **modify.**
  - `preflight` creates a worktree, through the projects module, when a chat is active and that's possible;
  - `POST /api/chats` returns `{ id, repoId }`;
  - `GET /api/chats/new-info`;
  - the stop body `removeWorktree`;
  - the first-message note.
- `packages/cli/src/ui/projects.mjs`: **modify.**
  - a context for a new worktree root, created on demand;
  - `worktreeOf` and `branch` in the listing;
  - pickers filter worktree projects;
  - global chats carry `mainRepoId`;
  - prune on list.
- `packages/cli/src/registry.mjs`: **modify.** The optional `worktreeOf` and `chatWorktree` on entries, and
  `registerWorktree(root, mainId, chatWorktree)`.
- `packages/cli/src/ui/server.mjs`: **modify.** Mount the global worktree routes.
- `packages/cli/src/ui/tasks.mjs`: **modify.** Serve `wireframes.html` with a `Content-Security-Policy: sandbox
  allow-scripts` header, for the iframe. (The `files` list already has `mtime`; no change is needed for detection.)

### UI

- `packages/ui/src/pages/chat/chat-page.tsx`: **modify.**
  - the New chat worktree note and progress;
  - selecting `{ id, repoId }`;
  - the panel layout (the chat narrows when it's expanded);
  - the auto-open triggers;
  - a skip link and landmarks.
- `packages/ui/src/components/task-panel.tsx`: **modify.** The card grows into the expanded panel: sizes, the resize
  handle, full width, Back/Close/Esc, the item viewer slot, the approval bar, and the phone sheet.
- `packages/ui/src/components/review-panel.tsx`: **create.** The expanded panel's viewer: doc, diff, file and image
  modes; the changed-files stepper; "Ask Claude about this".
- `packages/ui/src/components/approval-bar.tsx`: **create.** The pinned plan and commit approval, answering the
  pending prompt.
- `packages/ui/src/components/file-viewer.tsx`, `diff-view.tsx`, `image-viewer.tsx`, `changes-view.tsx`: **modify.**
  Render inside the panel instead of dialogs, with split/unified diffs, and a11y.
- `packages/ui/src/lib/review-panel.ts`: **create.** The panel state (open item, size, width) and the auto-open rules,
  with the closed-for-this-item memory.
- `packages/ui/src/pages/chat/message-list.tsx`, `activity-group.tsx`, `tool-call.tsx`: **modify.** Clickable file
  paths and Edit/Write/Read rows open the panel; live regions.
- `packages/ui/src/components/markdown.tsx`: **modify.** Turn file paths in inline code into buttons that open the
  panel, when they resolve inside the repo.
- `packages/ui/src/pages/chat/permission-card.tsx`, `question-card.tsx`, `decision-dock.tsx`: **modify.** Compact
  choice rows (radio-group pattern), checkboxes plus Submit, the inline Other field, and key hints.
- `packages/ui/src/components/choice-rows.tsx`: **create.** The shared compact rows (single and multi) used by both
  cards.
- `packages/ui/src/components/app-sidebar.tsx`, `chat-row.tsx`, `project-picker.tsx`: **modify.** The worktree badge,
  hiding worktree projects, and a11y.
- `packages/ui/src/pages/chat/chat-top-bar.tsx`: **modify.**
  - The End chat dialog gets the "Also remove its worktree?" checkbox, with its reason.
  - The menu gets icons and shortcuts.
  - a11y.
- `packages/ui/src/pages/health/health-page.tsx`: **modify.** The Worktrees section, with Remove; a11y.
- `packages/ui/src/pages/setup/*.tsx` (setup-page, setup-hub, config-form, guardrails-section, agents-skills,
  appearance-card, phone-access, save-dialog, other-fields): **modify.** One field layout, help text, inline errors,
  the sticky Save bar, and a11y.
- `packages/ui/src/pages/overview/overview-page.tsx`, `install/install-wizard.tsx`, `pair/pair-page.tsx`,
  `pair/not-paired.tsx`, `pages/chat/ticket-picker.tsx`, `minimap.tsx`, `composer.tsx`, `chat-controls.tsx`,
  `working-indicator.tsx`, `notices.tsx`, `mobile-chat-list.tsx`, `mobile-tab-bar.tsx`: **modify.** The a11y fixes the
  audit finds (names, roles, focus, live regions, contrast and motion).
- `packages/ui/src/index.css`, `lib/palette.ts`: **modify.** Focus-ring tokens, contrast fixes per palette, and
  reduced-motion rules.
- `packages/ui/src/lib/api.ts`, `lib/types.ts`, `lib/queries.ts`: **modify.** The new routes and fields
  (`new-info`, worktrees, the stop body, `repoId` in the create response, `worktreeOf`/`mainRepoId`).

### Tests, tooling and docs

- `packages/cli/test/ui/worktrees.test.mjs`: **create.** Covers:
  - creation (branch from `origin/<default>`, the local fallback, the sibling path, `.env*` copied and nothing else);
  - the no-Shipline refusal;
  - rollback on failure;
  - registration with `worktreeOf`;
  - the safety rules (merged, pushed, dirty, unpushed);
  - removal and branch deletion;
  - prune of a missing folder;
  - the list.
- `packages/cli/test/ui/chat.test.mjs`: **modify.**
  - a second chat creates a worktree and returns its `repoId`;
  - the first chat doesn't;
  - stop with `removeWorktree`;
  - the first-message note.
- `packages/cli/test/registry.test.mjs`: **create.** The registry has no tests today. Cover the new
  `worktreeOf`/`chatWorktree` fields, `registerWorktree`, and that old entries and old readers still work.
- `packages/cli/test/ui/chat.test.mjs` (also listed above): the project list hides worktree projects, and chats carry
  `mainRepoId`.
- `packages/cli/test/fixtures/fake-claude.mjs`: **modify** only if a scenario needs a new directive.
- `packages/cli/test/fixtures/streams/a11y-plan-approval.jsonl`, `a11y-commit-approval.jsonl`,
  `a11y-question-multi.jsonl`: **create.**
- `scripts/a11y-fixture/`: **create.** The fixture repo (Shipline committed on main), a seeded task folder (`plan.md`,
  `verification.md`, `wireframes.html`) and an image.
- `packages/cli/src/ui/prompts.mjs`: **modify.** Tag pending prompts with `fixed: 'plan' | 'commit'`, using the repo's
  `FIXED_QUESTIONS` with the packaged copy as fallback.
- `packages/ui/src/lib/types.ts`: **modify** (also listed above). `PromptEvent.fixed`.
- `packages/ui/src/app.tsx`: **modify.** The skip link and landmarks.
- `packages/ui/src/components/ui/dialog.tsx`, `dropdown-menu.tsx`, `radio-group.tsx`, `tabs.tsx`, `sheet.tsx`:
  **modify** as the audit requires (focus return, names, roles).
- `scripts/a11y.mjs`: **create.** The axe-core run over every page and state, described in 18.
- `package.json` (root): **modify.** The `a11y` script and the two devDependencies. `pnpm-lock.yaml`: **modify.**
- `.github/workflows/cli.yml`: **modify.** On the full Linux job: install Chromium, then `pnpm a11y`.
- `docs/accessibility.md`: **create.** What's supported, the manual checklist, and how to run `pnpm a11y`.
- `docs/usage.md`, `README.md`, `packages/cli/CHANGELOG.md` (the 3.0.0 entry): **modify.** Worktree chats, the review
  panel, accessibility.

## Behavior & Edge Cases

- **Worktree creation races:** two New chat requests at once both get worktrees; each uses a fresh random id, and a
  path collision retries once with a new id.
- **The main checkout has uncommitted Shipline changes** (edited rules, not committed): the worktree gets main's
  committed version. The start note says "uses the committed Shipline rules".
- **`.env*` contains secrets:** they're copied file to file with mode 0600, never read into the UI or logs. Only the
  names appear in the notice.
- **The default branch can't be resolved:** use the main checkout's `HEAD` commit, and say so in the notice.
- **A worktree chat's branch is checked out elsewhere:** that can't happen for `chat/<id>`. If Claude later switches
  the worktree to a branch already checked out in another worktree, git refuses, and Claude sees git's error as
  usual.
- **The UI server restarts:** worktree projects come back from the registry, and their chats are listed and
  resumable like any other.
- **Removing a worktree while its chat is active:** refused (`409 chat-active`), with "End the chat first".
- **A worktree folder deleted by hand:** pruned from the registry, and its chats are shown as ended with "worktree
  removed". They can't be resumed.
- **Panel auto-open while the panel is expanded on something else:** it switches to the new item only if you
  haven't interacted with the panel in the last 30 s. Otherwise it shows a "Plan ready: view" pill in the panel header.
- **Approval answered in the composer while the panel bar shows:** the bar disappears through the same prompt state,
  so there's no double answer. The server already rejects a second answer to a prompt.
- **Wireframes iframe:** no same-origin, no top navigation and no popups, so links inside wireframes do nothing.
- **A large diff** (over 3000 lines): the existing truncation note is shown with "Open in editor".
- **Phone with a worktree chat:** works the same. The badge is shown in the chat list.
- **A11y check flakiness:** pages are checked after network idle and the SSE first event, and animations are disabled
  through reduced motion in the check.

## Constraints

- **Dependencies:** no new runtime dependencies. `playwright-core` and `axe-core` are dev-only at the repo root, never
  in the published package. Hooks are untouched (Node 18).
- **Security:**
  - Worktree paths are built from the main root plus a generated id, never from user input.
  - `git` runs through `execFile` with argument arrays.
  - Removal only ever touches registered chat worktrees (`chatWorktree` set).
  - The wireframes iframe is sandboxed.
  - The file route stays limited to the repo root.
- **Windows:** the 0600 mode on copied `.env*` files is best effort (Windows ACLs aren't changed). Worktree paths use
  the drive-letter form git prints.
- **Esc priority:** an open prompt's option list handles Esc first, and only on its Deny row. Otherwise Esc collapses
  the panel.
- **Performance:**
  - Worktree creation runs off the request thread, with progress shown.
  - The disk-use figure is computed only for Health, and cached for 60 s.
  - The panel diff renders lazily for large files.
- **The bundle may grow** by at most 25 KB gzipped over part 2's 289.8 KB. If it would grow more, the builder
  lazy-loads the review panel's diff and file views (a dynamic import) and reports it.
- **CI time:** the a11y job adds at most about 2 minutes, on one job.

## Verification

- **Test suite:** the new and updated tests; `npm test`, the UI typecheck, `format:check` and the UI build green;
  `pnpm a11y` with zero violations; CI including Windows (worktree paths with drive letters) and Node 18 hooks.
- **Manual:**
  1. **Parallel chats.**
     - Start chat A. Start chat B: the note shows, B runs in `<repo>.worktrees/chat-…`, and `.env` was copied.
     - Make B edit files and run tests while A edits: no interference.
     - End B: removal is offered, with the right default.
     - Health lists and removes leftovers.
  2. **No Shipline on main:** a repo with an uncommitted install refuses B with the message.
  3. **Review panel.**
     - Ask for a plan: the panel opens on `plan.md` without stealing focus, and Approve in the bar answers.
     - "Ready to commit" opens the diff, and `j`/`k` steps through the files.
     - Clicking a path in chat opens the file or its diff.
     - Resize, full width and Esc work; the width is remembered.
     - Select text, then Ask Claude about this: the quote is in the composer.
  4. **Options.**
     - The permission card works by arrows, numbers and Enter.
     - A multi-select question uses checkboxes and Submit.
     - Typing in Other selects it.
  5. **Setup:** the same field layout everywhere; the Save bar appears with changes and Discard resets.
  6. **Accessibility:**
     - a keyboard-only run of the flow in `docs/accessibility.md`;
     - VoiceOver announcements (a reply finished, a prompt waiting, the plan ready);
     - 200% zoom;
     - reduced motion;
     - contrast spot checks in two palettes, light and dark.
  7. **Phone:** the panel sheet with the approval bar, and worktree chats listed.

## Open Questions

- **Decided while drafting, for review:**
  - the `chat/<6 hex>` branch and `chat-<6 hex>` folder names;
  - the first-message note (prepended, since `--append-system-prompt` is forbidden);
  - the resize range of 35–75% and 55% default;
  - auto-open not switching away from an item you used in the last 30 s;
  - `j`/`k` for the diff stepper;
  - links in wireframes doing nothing;
  - the 25 KB bundle budget;
  - which pages and states `scripts/a11y.mjs` covers (all of those in 16).
- **The first-message note** is visible in the chat transcript as part of your message. If that's unwanted, the
  alternative is a Shipline hook message on session start for worktree chats, which would touch the hooks.
- **The a11y job in CI** installs Chromium on each run (about 150 MB download). A cached install may be needed if it
  makes CI slow.
