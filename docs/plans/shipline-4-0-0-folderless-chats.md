# Shipline 4.0.0: chats without a folder, which become a project when the work needs one

**Status:** Approved (2026-12-16)
**Release:** inside 4.0.0 (unreleased; branch `release/4-0-0`, uncommitted). Desktop app only.
**Related:** the "never offer git init in home, root, system folders or folders of repos" rule is already in place
(`packages/cli/src/ui/git-init-safety.mjs`, with its tests). It is not part of this plan.

**Stakes:** high. It sets a permission boundary (which tools a folderless chat may use), creates folders and git
repositories in places the user picks, and copies Claude Code's own session files.

## Request

> i have faced one issue, that is if i have to have a normal chat in the shipline app, i am required to select a folder,
> that is fine (could be improved), but when i select a folder (root or a parent folder), it tells me to initialize git
> there which i think is not correct

When asked which fix to plan, the user chose:

> B: chat without a folder, as soon as the chat turns towards planning it should ask for folder picker and then we can
> initialize git there (we should create our own named folder there)

The part of the issue about root and parent folders is already fixed separately (`git-init-safety.mjs`).

## Problem & Goal

In the desktop app, every chat needs a project folder that is a git repository. To just talk to Claude, you first have
to pick a folder and, if it isn't a repo, start git there. That's the wrong question for a plain conversation, and in a
parent or home folder it was dangerous.

**Goal:** you can start a chat with no folder at all. When the conversation turns to planning or building something,
the app offers to create a new, named project folder in a place you choose. It starts git there, sets the project up
the way the app sets up repos (nothing committed into the repo), and the same conversation carries on inside the new
project, with full history and the normal Shipline path.

**Success:**

1. **New chat:** "New chat" works without a folder.
2. **The offer:** asking Claude to build something brings up a "Create a project" card. Claude raises it itself, and a
   header button does the same any time.
3. **Create:** it makes `<location>/<name>`, runs `git init` with an empty first commit, and registers it as an app
   repo.
4. **Continuation:** the chat continues there with everything Claude knew, without any retyping.

## Scope

### In

1. **Folderless chats (desktop app):**
   - a "Chats" section at the top of the sidebar, with a **New chat** button;
   - **New Chat** in the app menu, Cmd+N, starts one from anywhere, including inside a project. A new chat inside a
     project still uses the existing New chat button;
   - several of them can run at once.
2. **What a folderless chat can do:** talk, use web search and fetch, and read attachments. It **cannot** edit files or
   run commands. It runs in its own empty private folder in the app's data.
3. **Two ways to get the "Create a project" card:**
   - Claude calls a new Shipline tool, `request_project`, when the work needs files or code;
   - a **Make this a project** button in the chat header, there all the time.
4. **The card:**
   - a name field, prefilled from Claude's suggestion and made folder-safe, editable;
   - a location chosen with the native picker, remembered, with a default (see Behavior);
   - the final path shown before you confirm;
   - **Create** and **Not now**.
5. **Create:**
   - makes the folder;
   - runs `git init -b main` and makes an empty first commit, asking for a git identity if it's missing, as the
     existing git-init dialog does;
   - registers the folder as a machine (app) repo, with nothing committed.
6. **Moving the conversation:**
   - Claude's session file is copied into the new folder's Claude project directory;
   - the chat then continues in the new project with `--resume`, and Shipline sends one line: "The project folder is
     ready at <path>; continue."
   - **Fallback**, if the spike (see Verification) shows `--resume` can't continue there: Claude writes a short brief,
     a fresh chat starts in the new project with it, and the old chat links to the new one.
7. **Not now:** Claude is told you'd rather keep talking. It carries on without files and doesn't call
   `request_project` again in that chat unless you ask it to build something. The header button stays available.
8. **After the move:**
   - the chat moves under its new project in the sidebar;
   - the folderless entry stays in Chats with a "moved to <project>" badge until you delete it, and opening it opens the
     chat in its project. There is no separate "Moved to" page.
9. **Delete:** deleting a folderless chat removes its private folder and its Claude session file.
10. **Phone (paired):** a phone can start and continue folderless chats. On a phone, the card reads "Finish this on
    your computer", with no Create button.

### Out

- **A plain chat in an existing non-git folder** (option A).
- **A repo picker for parent folders** (option C). The safety dialog already offers "Open <repo>" for repos it finds.
- **Continuing into an existing project.** Only a new folder is created.
- **Files before the move.** A folderless chat can't write any, so there is nothing to carry over.
- **The browser UI** (`shipline ui`): unchanged.
- **Committing Shipline into the new repo.** It is always app setup.

## Surface Area

### Storage (new; app data, never in a repo)

- **The folder:** `<SHIPLINE_HOME>/chats/<chatId>/` is each chat's empty private working folder, where Claude runs.
- **The list:** `<SHIPLINE_HOME>/chats/chats.json`:

  ```json
  { "version": 1, "chats": [ { "id": "<uuid>", "title": "…", "createdAt": "…", "movedTo": null | { "repoId": "…", "root": "…", "chatId": "…", "at": "…" } } ] }
  ```

  It is written through a temp file and a rename, as the other store files are. `title` comes from the first user
  message (the same rule project chats use).

### Hosting: one hidden scratch project per chat

- **The context:** each folderless chat is served by its own lightweight project context in `projects.mjs`.
  - It has `mode: 'scratch'`, `root` set to its private folder, and the id `chat-<chatId>`.
  - It reuses the existing chat machinery: `createChats`, `createPrompts`, the relay, the stream, and the phone and
    SSE support.
  - It has no `watch`, tasks, PR watch, git, Setup, usage-per-repo or worktree routes, so only the chat routes, the
    relay route and the minimal routes the chat page needs are mounted.
- **Kept out of project lists:** scratch contexts are never written to the registry or `machine/repos.json`. They never
  appear in Overview or the project list, nor in Usage or Live review project lists.
- **Claude's limits:** the claude flags come from a new `scratchChatFlags()`, in the same shape as
  `machineChatFlags()`:
  - **A settings file**, `<SHIPLINE_HOME>/chats/settings.json`, rendered once. Its `permissions.deny` is
    `["Edit","Write","MultiEdit","NotebookEdit","Bash"]`. It allows the web tools to run without a prompt and holds
    no hooks.
  - **A system prompt file**, `<SHIPLINE_HOME>/chats/system-prompt.md`:
    - this chat has no project folder and can't edit files or run commands;
    - when the user wants something built or planned in files, call `mcp__shipline_ui__request_project` with
      `{ name, reason }`;
    - when it returns `declined`, keep helping in conversation and don't call it again unless the user asks to build;
    - when it returns `created`, stop; the conversation continues in the project.
  - **Passing them in:** they go through the existing `machine` branch of `buildArgs`. `--settings` and
    `--append-system-prompt-file` are already allowed only there, and no new flag is added.

### Relay: a second tool

- `relay.mjs` lists a second tool, `request_project`, with `{ name: string, reason: string }`. Its calls go to their
  own route, `/api/repos/chat-<id>/project/request`, not through `approve`'s path (Detailed design 7).
- `prompts.mjs` turns a `request_project` call into a pending card of `kind: 'project'`. It answers the relay with:
  - `{ result: 'created', root }` after Create;
  - `{ result: 'declined' }` after Not now, the 25-minute timeout, or a phone answering;
  - `{ result: 'unavailable' }` when the call comes from a chat that isn't folderless. The relay only lists the tool
    for scratch chats, so this is defence in depth.
- **The header button** posts `POST /api/repos/chat-<id>/project/offer`. It opens the same card, with the title as the
  name suggestion, and no Claude call is waiting on it.

### API (desktop only; mounted only when `app.desktop`)

- `GET /api/chats-folderless` returns `{ chats: [...] }` from `chats.json`.
- `POST /api/chats-folderless` returns `{ id, repoId: 'chat-<id>' }` for a new chat; the UI then uses the normal chat
  routes under that repo id.
- `DELETE /api/chats-folderless/:id`:
  - stops the chat if it's running;
  - removes `<home>/chats/<id>/` and the session's `.jsonl` and `<id>/` folder at the **direct path only**, with no
    search (Detailed design 15);
  - drops the entry.
- `POST /api/repos/chat-<id>/project/offer {}` opens the card (the header button).
- `POST /api/repos/chat-<id>/project/create { name, parent, identity?: { name, email }, promptId? }`:
  - checks the name;
  - makes `<parent>/<name>`;
  - runs git init and the first commit through the existing `gitInit` code, which is moved into a shared function;
  - registers the repo with `addMachineRepo`;
  - moves the session, then starts the chat in the new project;
  - answers the waiting `request_project` call when there is one;
  - returns `{ repoId, chatId, root, mode: 'resume' | 'brief' }`.

  **Errors:**
  - `400 bad-name`: empty, `.`/`..`, a `/`, or a reserved name;
  - `409 exists`: the folder already exists;
  - `409 git-identity`: same shape as today;
  - `409 init-not-here`: the parent is unsafe, from `parentBlocked(parent)` (Detailed design 6);
  - `409 already-git`: the parent is inside an existing git repository, so a new repo there would be nested;
  - `400 bad-dir`: the parent isn't an absolute path to an existing directory;
  - `403 laptop-only`: the request came from a paired phone (Detailed design 8).
- `GET`/`PUT /api/preferences` gains `projectsLocation` (the last-used location).

### Moving the session

1. Wait for the scratch chat's current turn to end. On Create, the `request_project` call returns `created` and the
   turn finishes; for the header button, the chat must be idle.
2. End the scratch chat process.
3. Copy `<claude projects>/<encode(scratch root)>/<sessionId>.jsonl` to
   `<claude projects>/<encode(new root)>/<sessionId>.jsonl`, and copy the `<sessionId>/` folder (subagents) when it
   exists. The source is kept until the folderless chat is deleted.
4. In the new project's context, add the chat to its sessions with the same `sessionId` and start it with `--resume`
   in the new root.
5. Send the line "The project folder is ready at <path>; continue." as a user message.
6. Mark the folderless entry `movedTo`, then send SSE `chats-folderless` and the usual `projects` event.

**Fallback** (the spike's result decides; the builder reports which one):

1. Ask the scratch chat for a brief by sending it a message, and take its answer.
2. Start a new chat in the new project with "Continuing from an earlier conversation: <brief>".
3. Mark the folderless entry `movedTo`, as above. The response's `mode` is `'brief'`.

### UI (desktop)

- **Sidebar:** a "Chats" section above the projects.
  - It lists the folderless chats, newest first, each with a title and a "moved" badge.
  - Its **+** is New chat.
  - On a phone it is the same list in the existing mobile navigation.
- **Routes:** see Detailed design 5. Chat addresses stay `#/chat/<chatId>`.
- **Chat page, for scratch chats:**
  - no task card, Changes, Preview, worktree, ticket picker or Setup links;
  - the header shows **Make this a project**.
- **Project card** (`project-card.tsx`, shown in the decision dock):
  - the name field;
  - the location, with the path and a **Change…** button that opens the native folder picker;
  - the full path preview;
  - Claude's reason when it called the tool;
  - an identity form when needed, using the same fields as `git-init-dialog.tsx`, factored out;
  - **Create** and **Not now**.

  On a phone, the card shows "Finish this on your computer" instead of Create.
- **Moved chats:** after Create, the page navigates to the new project's chat, at the same `#/chat/<chatId>`.

## Files to Touch

**CLI (`packages/cli`)**

- `src/ui/scratch-chats.mjs` — create:
  - `chats.json` read and write;
  - folder create and delete;
  - `scratchChatFlags()`;
  - rendering `settings.json` and `system-prompt.md`;
  - `moveSession(fromRoot, toRoot, sessionId)`;
  - name checks (`safeProjectName`).
- `src/ui/projects.mjs` — modify:
  - the `scratch` context kind (`chat-<id>`, mounted on demand, never registered);
  - its reduced route table;
  - the `chats-folderless` and `project/*` routes;
  - excluding scratch from every project list.
- `src/ui/accounts.mjs` — modify: move the body of `gitInit` into an exported `initRepo(dir, identity)` for reuse; the
  route behaviour is unchanged.
- `src/ui/chat.mjs` — modify:
  - accept an existing `sessionId` to start with `--resume` in a new context (the move);
  - for the fallback, a helper that sends a message and collects the reply text.
- `src/ui/prompts.mjs` — modify: the `project` card kind, its answers, and the relay forwarding for `request_project`.
- `src/ui/relay.mjs` — modify: list and forward `request_project` only when `SHIPLINE_UI_RELAY_TOOLS` names it
  (Amendment 3).
- `src/ui/git-init-safety.mjs` — modify: a new `parentBlocked(dir)`. It blocks the disk root, system folders and
  `~/Library`, but allows home and its standard folders (Detailed design 6). `initBlocked` is unchanged.
- `src/ui/prompts.mjs` — also modify: in a scratch context, `approve` answers `allow` itself for three tools
  (Detailed design 17).
- `src/ui/chat-routes.mjs` — modify: `POST /api/chats` in a scratch context uses the `chats.json` id and never makes a
  worktree (Detailed design 14).
- `src/ui/http.mjs` — modify: export `laptopOnly(who)`, moved from `accounts.mjs` (Detailed design 19).
- `src/ui/projects.mjs` — also `chatRepo` (`GET /api/chats/:chatId/repo`) resolves folderless chats (Detailed design 5).
- `src/ui/store.mjs` — no change (Delete removes the scratch store with the existing `storeDir`).
- `src/ui/preferences.mjs` — modify: `projectsLocation`.
- `src/ui/usage/index.mjs` — modify: count moved sessions toward their project (Detailed design 16). Scratch roots
  stay out of the repo list. `live-review.mjs` follows from it with no change of its own.
- `test/ui/scratch-chats.test.mjs` — create:
  - the store, with names, deletion, and `movedTo`;
  - the flags and rendered files (the deny list and system prompt);
  - `moveSession` copying the transcript and the subagents folder;
  - the routes: new, list, offer, create (`bad-name`, `exists`, `git-identity`, `init-not-here`), and delete;
  - scratch never in projects, overview or usage lists;
  - the relay `request_project` path with fake claude: created, declined, timeout, and the phone answer;
  - the move: the chat resumes in the new project, and the continue line is sent.
- `test/fixtures/fake-claude.mjs` and `test/fixtures/streams/request-project.jsonl` — modify and create: a stream that
  calls `request_project`.

**UI (`packages/ui`)**

- `src/lib/types.ts`, `src/lib/api.ts`, `src/lib/queries.ts`, `src/lib/events.ts` — modify: folderless chats, the
  `project` prompt kind, the create and offer calls, the `chats-folderless` event, and `projectsLocation`.
- `src/components/app-sidebar.tsx` — modify: the Chats section and New chat.
- `src/app.tsx` — modify:
  - a `current` project for `chat-<id>` built from the folderless entry;
  - the not-found redirect accepts scratch ids;
  - the `onNewChat` handler (Detailed design 5, 10).
- `src/lib/use-chat-selection.ts` — modify: fall back to the folderless list.
- `packages/desktop/src/main.mjs`, `packages/desktop/src/preload.cjs` — modify: a **New Chat** menu item (Cmd+N) and
  `onNewChat` in the bridge.
- `src/pages/chat/chat-page.tsx`, `chat-top-bar.tsx` — modify: scratch mode (hidden parts, the Make this a project
  button, the moved state).
- `src/pages/chat/project-card.tsx` — create: the card.
- `src/pages/chat/decision-dock.tsx` — modify: render the project card.
- `src/components/git-identity-fields.tsx` — create: the identity fields, factored out of `git-init-dialog.tsx`.
- `src/components/git-init-dialog.tsx` — modify: use the shared fields.

**Checks and docs**

- `scripts/a11y.mjs` — modify by hand, without prettier:
  - add states: the sidebar with Chats, a scratch chat, the project card (with a reason, and with the identity form),
    the phone card, and a moved chat.
- `packages/desktop/scripts/smoke.mjs` — modify: New chat, then the `request-project` stream with a fake claude, then
  Create in a temp location; expect the new project to open with the chat.
- `packages/cli/CHANGELOG.md` — modify: a 4.0.0 entry.
- `docs/plans/shipline-4-0-0-desktop-ui-feedback.md` — modify: add item 12 (this issue), marked planned here.

## Behavior & Edge Cases

- **Location default:** the last-used location (`projectsLocation`). If there is none, `~/Projects` when it exists,
  else `~/Documents`. The picker can choose any folder that `parentBlocked` allows (Detailed design 6). Home,
  Documents, Desktop and Downloads are all valid parents.
- **The name:**
  - It is trimmed, spaces become `-`, and case is kept.
  - Characters outside `[A-Za-z0-9._-]` are removed.
  - It is at most 64 characters and can't start with `.`.
  - When the folder exists, the card shows "A folder with that name is already there" and Create stays disabled.
- **Create fails midway** (git error after the folder was made): remove the new folder if it is still empty apart from
  `.git`, leave the folderless chat untouched, and show the error on the card.
- **The session copy or resume fails:** the project still exists. Use the fallback brief, and say "Continued with a
  brief" in the new chat.
- **The chat is busy when the header button is pressed:** the button is disabled while a turn runs.
- **Several folderless chats** run at once, each with its own context and process.
- **App quit while the card is open:** the relay call ends, as today, and the card is gone on relaunch. The button
  still works.
- **Claude tries Edit or Bash anyway:** the settings deny it, and Claude sees the denial. The system prompt steers it to
  `request_project`, so no approval card appears for denied tools.
- **Deleting a moved chat** removes only the scratch folder and the old session copy. The project and its copy stay.
- **A phone answers:** "Not now" from a phone counts as declined. A phone can't Create.

## Alternatives considered

| Option | Why not chosen |
|---|---|
| A plain chat in any non-git folder (option A) | The user didn't pick it. Folderless chats cover the "just talk" case without git. |
| A repo picker inside parent folders (option C) | The user didn't pick it. The safety dialog already offers "Open <repo>" for repos it finds. |
| One shared "Chats" space hosting many chats | `chat.mjs` runs one active chat per context, so it would need reworking. One scratch context per chat reuses it as is. |
| Always start a fresh chat with a brief in the new project | It loses the exact history. It is kept only as the fallback, if resume in a new folder fails. |
| Full Claude, with files and commands, in the scratch folder | The user chose talk, web and images only. Files belong in a real project with git and the guardrails. |
| Only a manual button, or only Claude asking | The user chose both. |
| Committing Shipline into the new repo | The user chose app setup only (machine mode), the same as other app-opened repos. |

## Assumptions

- **Resuming in a new folder:** copying a session `.jsonl` into another folder's Claude projects directory lets
  `claude -p --resume <id>` continue it there. This is **unverified**; the build starts with a spike, and the brief
  fallback covers a failure.
- **The deny rules:** `permissions.deny` in a `--settings` file stops those tools in every permission mode.
- **Images:** image attachments travel inside the user message, so denying `Read` doesn't break them.
- **No new flags:** the machine flag path (`--settings`, `--plugin-dir`, `--append-system-prompt-file`) works for a
  context that isn't a git repo.
- **The relay** can serve a second tool beside `approve` with no change to Claude Code's `--permission-prompt-tool`
  wiring.
- **Shipline's chat id is the Claude session id** (`chat.mjs` passes the chat id as `--session-id` / `--resume`).

## Risks

| Risk | Likelihood / impact | Mitigation |
|---|---|---|
| Resume in a new folder doesn't work, or works partly (wrong cwd, lost tool state) | Medium / medium | Spike first; detect a failed resume (Amendment 4) and fall back to the brief |
| A folderless chat reaches files through a tool that isn't denied (an MCP server, a new built-in tool) | Low / high | Deny the known file and shell tools; every other tool still needs an approval card |
| Create leaves a half-made folder (git fails after mkdir) | Low / low | Remove the new folder if it holds nothing but `.git`; the chat is untouched |
| Scratch contexts leak into project lists, usage or Live review | Medium / low | They are never written to the registry or `machine/repos.json`; tests check every list |
| A Claude Code update changes the session file layout | Low / medium | The move uses `findTranscript`, and a failure falls back to the brief |

## Rollout and rollback

- It ships inside 4.0.0, desktop only. Every new route is mounted only when `app.desktop` is true, and the browser UI
  is unchanged.
- **Rollback:** remove the sidebar section and the routes. Existing folderless chats are only files under
  `<SHIPLINE_HOME>/chats/`, and moved chats are ordinary projects that keep working.
- No data is migrated. Nothing in a repo or the registry changes for existing projects.

## Constraints

- No new dependencies and no new claude flags. Use the existing `machine` flag path; `FORBIDDEN_FLAGS` is unchanged.
- Never write outside `<SHIPLINE_HOME>/chats/`, the scratch chat's store (`<SHIPLINE_HOME>/projects/<key>/`), the
  chosen `<parent>/<name>`, and Claude's own projects directory (the session copy).
- Scratch contexts must never reach the registry, `machine/repos.json`, usage indexing or Live review.
- The git init safety rule applies to the parent.
- Desktop only: the routes are mounted under `app.desktop`. The browser UI behaves exactly as today.

## Verification

1. **Spike first** (the builder, with real `claude`, on a throwaway session; note the claude version):
   - start a session in folder X with one exchange;
   - copy its `.jsonl` to folder Y's encoded project directory;
   - run `claude -p --resume <id>` in Y and check that it recalls the exchange and that tools run with Y as the working
     directory.

   Record the result in this plan. It picks resume or brief.

   **Spike result (2026-12-16, claude 2.1.348, `--model haiku`, two throwaway folders):** resume works, so the build uses the
   resume path and keeps the brief as the fallback only.
   - Folder X: `claude -p --session-id <uuid> "remember the word PELICAN"` answered OK. Its session file was
     `~/.claude/projects/<encoded X>/<uuid>.jsonl` (the real path is encoded: `/private/tmp/...`, not `/tmp/...`).
   - The file was copied to `~/.claude/projects/<encoded Y>/`, then `claude -p --resume <uuid>` in Y answered **PELICAN** and
     named Y as its working directory ("an environment update changed it from spikeX"). So the history carries over and the
     working directory follows the folder it is resumed in.
   - With `--settings` (allow `WebSearch`, deny `Bash`) in the never-trusted folder Y: the deny rule held (Claude had no Bash
     tool) and `WebSearch` ran without a permission prompt. This was `-p` print mode with no permission-prompt tool, so it does not
     show what stream-json mode does when the folder is untrusted; Detailed design 17 (the relay auto-allows the three tools)
     stays, so nothing depends on the allow rules.
   - Cleanup: both temp folders and both copied session files were removed.
2. **CLI:** `test/ui/scratch-chats.test.mjs` and the full `pnpm test:cli`.
3. **UI:** typecheck, build, `format:check`, and `pnpm a11y` with 0 violations.
4. **Packaged app:** `pnpm desktop:dist`, then `pnpm desktop:smoke` with the new step.
5. **Manual, in the installed app:**
   1. New chat, then talk without a folder; a web question works.
   2. Ask it to "build a small todo app". The card appears with a suggested name, and Create makes
      `~/Projects/<name>` with git. The chat continues there with history, and Claude starts the Shipline path.
   3. Press Not now; Claude keeps talking and doesn't ask again. Then use the header button and Create.
   4. Delete a moved folderless chat; the project stays.
   5. On a paired phone, the card says "Finish this on your computer".

## Open Questions

- **A message sent while a header-button offer card is open:** it is sent normally, and the card stays until answered
  or dismissed. Accepted.
- **`projectsLocation`:** it must be an absolute path to an existing directory, otherwise it is ignored and the default
  applies. Accepted.

- **Resume in a new folder** is unverified until the spike. The fallback is decided (a brief), so the build continues
  either way.
- **The 25-minute `request_project` wait:** a card left open that long expires as declined, the same as other prompts.
  This is accepted.

## Detailed design (overrides the sections above where they differ)

The "Amendment" numbers used elsewhere in this plan refer to the items below.

1. **Hosting a scratch chat.**
   - **The mode:** a new project mode, `'scratch'`. Context ids are `chat-<id>`.
   - **The lookup:** `contextFor` in `projects.mjs` recognises the `chat-` prefix, on the desktop only. It builds the
     context from `chats.json`, through `lookup`, and never from the registry. An unknown id is 404 `unknown-repo`.
   - **Its claude flags:** `ctx.machineFlags` returns `scratchChatFlags()` when `projectMode === 'scratch'`. They go
     through the existing `machine` argument of `buildArgs` (`--settings`, `--plugin-dir`,
     `--append-system-prompt-file`). No existing `MACHINE` check changes.
   - **Mounted routes:** only these, filtered by path in `projects.mjs`. `chat-routes.mjs` keeps its table unchanged.
     - `GET`/`POST /api/chats`
     - `/api/chats/:id`
     - `/api/chats/:id/events`
     - `/api/chats/:id/message`
     - `/api/chats/:id/queue`
     - `/api/chats/:id/interrupt`
     - `/api/chats/:id/stop`
     - `/api/chats/:id/kill`
     - `/api/chats/:id/continue`
     - `/api/chats/:id/images/:ref`
     - `/api/chats/:id/agents`, `/api/chats/:id/agents/:agentId`
     - `/api/chats/:id/anchors`
     - `/api/chat/commands`, `/api/chat/controls`
     - the prompt routes, `/api/relay` and `/api/prompts/:id`
     - `/api/project/offer`, `/api/project/create`, `/api/project/request`
   - **Not mounted:** `dev*`, `pr*`, `shell*`, `trust`, `new-info`, `dev/override`, and every task, Setup, usage,
     worktree and git route.
2. **The tool surface.**
   - `permissions.deny` in `<home>/chats/settings.json` is
     `["Edit","Write","MultiEdit","NotebookEdit","Bash","PowerShell","Read","Glob","Grep"]`.
   - `permissions.allow` is `["WebSearch","WebFetch","mcp__shipline_ui__request_project"]`. Claude Code may ignore
     allow rules in an untrusted folder, so Detailed design 17 does not rely on them.
   - Image attachments still work, because they travel inside the user message.
   - Any other tool, such as the user's own MCP servers, still goes through the usual `--permission-prompt-tool`
     approval card.
   - The chat's permission-mode control applies as in other chats. Deny rules hold in every mode.
3. **The relay knows a chat is folderless.**
   - For scratch contexts, `writeMcpConfig` adds `SHIPLINE_UI_RELAY_TOOLS: 'approve,request_project'` to the relay's
     env. `relay.mjs` lists `request_project` only when that names it.
   - `approve` calls keep using `/api/repos/chat-<id>/relay`. `request_project` calls use the scratch context's own
     `/api/repos/chat-<id>/project/request` (Detailed design 7). Both carry the per-chat secret header, and the URL
     already identifies the scratch context.
4. **Resume and the sessions model.**
   - A Shipline chat's id is its Claude session id, and the moved chat keeps it.
   - On Create, after the project is registered:
     1. `moveSession` copies the `.jsonl` and the `<id>/` folder into the new root's Claude projects dir.
     2. `addChat(newRoot, { id, title, created, last_active: now, task_dir: null, task_dirs: [], status: 'ended' })`,
        with the title and created time taken from `chats.json`.
     3. Resume through the new context's existing `continue` path (`begin({ id, resume: true })`).
     4. Send "The project folder is ready at <path>; continue." through the existing message path, which queues it
        while the process starts.
   - History then reads `findTranscript(newRoot, id)` and finds the copied file.
   - **A failed resume** is when `continue` throws, or the process exits before its first stream event. Then the
     brief fallback runs, and the response's `mode` is `'brief'`.
   - **The project's name** in the sidebar's "moved to <project>" badge is the new folder's base name.

5. **Routing a folderless chat** (review R1-1). Chat addresses stay `#/chat/<chatId>`.
   - **Server:** `chatRepo` (`GET /api/chats/:chatId/repo`, `projects.mjs`) first scans real projects, as today. Only
     when no project has the id does it look in `chats.json`, and an entry that hasn't moved answers
     `{ repoId: 'chat-<id>', scratch: true }`. A moved chat's id is in its new project, so it resolves there. Ids never
     collide in practice: the project always wins.
   - **UI:** a `folderless` query (`GET /api/chats-folderless`) feeds the sidebar's Chats section, and
     `use-chat-selection.ts` falls back to it.
   - **The `current` project:** when the repo id starts with `chat-`, `app.tsx` builds `current` from the folderless
     entry, as `{ id: 'chat-<id>', name: <title>, mode: 'scratch' }`, instead of from `projects`. The "That chat was not
     found" redirect accepts such ids. Per-repo query keys use the repo id as today.
6. **Checking the location** (R1-2, R1-9).
   - **`parentBlocked(parent)`:** a new function in `git-init-safety.mjs`. It blocks the disk root, the system trees
     and exact system folders, and `~/Library`. It allows home and its standard folders, because `git init` runs in
     the new, empty `<parent>/<name>`, not in the parent.
   - **Before `mkdir`, Create checks in this order:**
     1. the parent is an absolute path to an existing directory (`400 bad-dir`);
     2. `parentBlocked` (`409 init-not-here`);
     3. `gitRootOf(parent)` is null (`409 already-git`);
     4. the name is valid (`400 bad-name`) and the target doesn't exist (`409 exists`);
     5. a git identity is available (`409 git-identity`).

     Only then does it make the folder.
7. **The relay path for `request_project`** (R1-3).
   - **No approval card:** the scratch settings add `mcp__shipline_ui__request_project` to `permissions.allow`, so
     calling it never raises an approval card.
   - **Its own route:** `relay.mjs` forwards `request_project` calls to their own URL,
     `/api/repos/chat-<id>/project/request`, with the same secret header and the body `{ name, reason, tool_use_id }`.
     They don't go through `askUi` or `/api/relay`.
   - **Its own answer:** `prompts.mjs` holds that request as a pending `kind: 'project'` card and answers with
     `{ result, root? }`. The relay returns that as the tool result text (JSON), not as a permission
     `{ behavior }`.
   - **Test:** a fake-claude test checks that the call raises the project card and no approval card.
8. **The phone, on the server too** (R1-5): `project/create` and `PUT /api/preferences { projectsLocation }` call
   `laptopOnly(who)` and answer 403 `laptop-only` to a paired device. `project/offer` and `project/request` stay open
   to the phone, so the phone can show its "Finish this on your computer" card.
9. **The scratch context's shape** (R1-6).
   - **Mode and repo:** `ctx.mode = 'scratch'` and `ctx.projectMode = 'scratch'`. `ctx.repo` is a stub:
     `{ root, mode: 'scratch', lib: { parseYaml }, requireWritable() {} }`.
   - **Kept out of project lists:**
     - `list()` (`projects.mjs` around line 498) does **not** filter on `'repo'`. It describes every loaded context
       that isn't an install context, so it gets an explicit `if (ctx.mode === 'scratch') continue;`.
     - `repoEntries()`, `reloadMachineConfigs` and `contextFor`'s re-checks already filter on `mode === 'repo'`.
     - `worktreeInfo` and every other `contexts.values()` loop are audited and skip scratch explicitly when they don't
       already.
     - A test loads a scratch context first, then checks `/api/projects`, the `projects` SSE event, Overview and the
       usage and Live review lists.
   - **The stub's `lib`:** it is `{ parseYaml }`, taken from the shipped template `lib.mjs`, because
     `GET /api/chat/commands` reads `app.repo.lib.parseYaml` (`chat-routes.mjs` around line 577). `fixedKindOf` needs no change,
     because it already falls back to the packaged questions (`prompts.mjs` around line 63). The builder checks every mounted handler for `app.repo.*` use
     (`requireWritable` is stubbed; `liveLock(app.repo.root)` works on the scratch root) and adds a test that each
     mounted route answers non-500 in a scratch context.
10. **Cmd+N** (R1-10): a **New Chat** item in the Electron app menu, with the accelerator `CmdOrCtrl+N`, sends
    `new-chat` to the renderer (`preload.cjs` `onNewChat`). `app.tsx` then creates a folderless chat and opens it. It
    works the same on every page.
11. **One order for Create** (R1-4), when a `request_project` call is waiting:
    1. Run the Detailed design 6 checks, then `mkdir`, `initRepo` and `addMachineRepo`.
    2. Answer the relay with `{ result: 'created', root }`.
    3. Wait up to 60 s for the scratch chat's turn to end (its `result` event). If it hasn't ended, send the existing
       interrupt, which still writes a complete transcript, because the tool already has its result.
    4. Stop the scratch process.
    5. `moveSession`.
    6. Resume in the new project and send the continue line.

    The HTTP request stays open through step 6's start, at most about 70 s, while the card shows "Creating…". From the
    header button (no call waiting), the chat must be idle, so steps 2–3 are skipped.
12. **The fallback brief** (R1-9):
    1. Resume the scratch chat in its own folder, where its session file still is, and ask it for the brief.
    2. Start a new chat in the project with that brief.

    If even that resume fails, start the new chat with the title and the line "The earlier conversation couldn't be
    carried over", and keep the folderless chat, so nothing is lost.
13. **Scratch store and plugin** (R1-7, R1-8).
    - **The store:** a scratch chat's `sessions.json`, lock, `mcp-<id>.json` and `ui.log` live in its store,
      `storeDir(<home>/chats/<id>)` under `<SHIPLINE_HOME>/projects/`. Delete removes that store too, and the
      Constraints list includes it.
    - **A dotfiles repo at `~`:** no special block. `mainRoot` only swaps roots when git's top level is the scratch
      folder itself. Scratch contexts never make worktrees (Detailed design 14), and a folderless Claude can't run
      git. The `already-git` check on the parent still stops Create from nesting a project inside such a home.
    - **The plugin:** `scratchChatFlags().pluginDir` is an empty plugin rendered once at
      `<SHIPLINE_HOME>/chats/plugin/` (only `.claude-plugin/plugin.json`, named `shipline-chat`). The Shipline workflow
      skills don't load in a chat that can't write files.

14. **The chat id is the `chats.json` id from the start.** `POST /api/chats-folderless` only creates the entry and its
    folder. The first message then goes to `POST /api/chats` in the scratch context, which calls
    `chats.start({ id: <chats.json id>, message, images, claudeVersion })` and skips the uncommitted-work worktree
    branch. A second `POST /api/chats` there answers 409 `chat-exists`; later messages use the normal message and
    continue routes. So the Shipline chat id, the Claude session id and the `chats.json` id are one value.
15. **Delete never searches** (folderless chats only). It removes only
    `<claude projects>/<encodePath(scratchRoot)>/<id>.jsonl` and `<id>/` at that exact path, never through
    `findTranscript`'s fallback scan, so a moved chat's project copy can't be found and deleted. A test removes the
    direct file first and checks the project's copy survives.
16. **Usage and Live review count a moved chat toward its project.** `listRepos()` also reads each repo's
    `sessions.json` ids into its entry. When a session's `cwd` matches no repo, the index assigns it to the repo whose
    `sessions.json` holds its id, before falling back to unmatched. A test moves a chat and checks it appears under
    the project in Usage. Scratch roots themselves stay out of the list.
17. **No approval card, whatever Claude Code's trust check does.** In a scratch context, the `approve` handler answers
    `allow` at once, with no card, when `tool_name` is `mcp__shipline_ui__request_project`, `WebSearch` or `WebFetch`.
    The allow rules in the settings file help when Claude Code honours them, but nothing depends on them. The spike
    also notes whether Claude Code's trust check affected `--settings` allow rules.
18. **The relay's request URL.** For scratch contexts, `writeMcpConfig` also sets
    `SHIPLINE_UI_PROJECT_URL: http://127.0.0.1:<port>/api/repos/chat-<id>/project/request`. `relay.mjs` posts
    `request_project` calls there.
19. **`laptopOnly` is shared.** It moves from a local function in `accounts.mjs` to an export of `http.mjs`, so the
    new routes and `accounts.mjs` use the same check.

## Review log

| ID | Severity | Finding | Response | Outcome |
|---|---|---|---|---|
| R1-1 | blocker | `#/chat/<repoId>/<chatId>` doesn't exist; scratch chats can't be routed; the moved id collides | Fixed: Detailed design 5; the user chose to open moved chats in their project, with no "Moved to" page | fixed |
| R1-2 | blocker | The parent check blocks the default `~/Documents` (and home, Desktop) | Fixed: `parentBlocked` (Detailed design 6) | fixed |
| R1-3 | major | `request_project` raises an approval card, and the relay can't return its answer | Fixed: allow rule, own route and answer shape (Detailed design 7) | fixed |
| R1-4 | major | Create's steps are in conflicting orders, with a deadlock or dangling-call risk | Fixed: one order with a timeout (Detailed design 11) | fixed |
| R1-5 | major | No server check stops a phone from calling Create; parent validation unstated | Fixed: `laptopOnly` and parent checks (Detailed design 6, 8) | fixed |
| R1-6 | major | The scratch context breaks `contextFor` and the list loops | Fixed: `ctx.mode = 'scratch'`, a stub repo (Detailed design 9) | fixed |
| R1-7 | minor | The scratch store lives under `projects/`; Delete leaves it | Fixed: Delete removes it; constraint updated (Detailed design 13) | fixed |
| R1-8 | minor | The plugin dir is unspecified for scratch chats | Fixed: an empty `shipline-chat` plugin (Detailed design 13) | fixed |
| R1-9 | minor | Fallback restart, identity order and nested-repo error unspecified | Fixed: Detailed design 6, 12 | fixed |
| R1-10 | minor | Cmd+N has no current meaning | Fixed: the user chose app-menu New Chat everywhere (Detailed design 10) | fixed |
| R2-1 | major | `list()` doesn't filter on `'repo'`, so scratch chats would show as projects (introduced by the R1-6 fix) | Fixed: an explicit skip in `list()`, the other loops audited, and a test after loading a scratch context (Detailed design 9) | fixed |
| R2-2 | minor | `/api/chat/commands` reads `app.repo.lib.parseYaml`, which crashes with `lib: null` | Fixed: the stub `lib` is `{ parseYaml }`, plus a non-500 test for each mounted route (Detailed design 9) | fixed |
| R2-3 | minor | Stale text: relay routing in Detailed design 3 and the relay section, the mounted list, and the "Moved to" name | Fixed: the relay section and Detailed design 1, 3 and 4 updated | fixed |
| R3-1 | minor | Detailed design 9 still showed `lib: null` in the stub shape | Fixed: `lib: { parseYaml }` | fixed |
| F1-1 | major | (fresh review) The scratch chat's id isn't tied to its `chats.json` id; `POST /api/chats` makes a random one | Fixed: Detailed design 14 | fixed |
| F1-2 | major | (fresh) Delete's `findTranscript` fallback can delete the project's transcript | Fixed: direct path only, plus a test (Detailed design 15) | fixed |
| F1-3 | major | (fresh) A moved session stays "unmatched" in Usage and Live review | Fixed: matched by session id through `sessions.json` (Detailed design 16) | fixed |
| F1-4 | major | (fresh) Claude Code's trust check may ignore the allow rules, bringing back approval cards | Fixed: the scratch `approve` auto-allows three tools; the spike notes the behaviour (Detailed design 17) | fixed |
| F1-5 | minor | (fresh) The `home-is-repo` block rests on a wrong reason | Fixed: block dropped; scratch never makes worktrees, and the `already-git` parent check stays (Detailed design 13, 14) | fixed |
| F1-6 | minor | (fresh) The Windows `PowerShell` tool isn't denied | Partial pushback: the desktop app is macOS-only (Windows and Linux are out of scope for 4.0.0). Fixed anyway: `PowerShell` added to the deny list | fixed |
| F1-7 | minor | (fresh) Relay URL, the `laptopOnly` export, and an unneeded `fixedKindOf` change | Fixed: Detailed design 18, 19; the `fixedKindOf` change dropped | fixed |
