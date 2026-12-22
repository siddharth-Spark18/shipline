# Shipline 4.1.0 polish, plan A: wording, bugs and flow fixes

**Status:** Approved (2026-12-18)
**Release:** the desktop app 4.1.0 (tag `v4.1.0`).
**Plan set:** this is the first of four plans, built in order:
- **A** (this): fixes.
- **B:** visual foundation.
- **C:** screens.
- **D:** Settings and lists.

They build on the six 4.1.0 plans already in the working tree on `release/4-1-0`.
**Source:** the design review `.claude/design-reviews/2026-12-18/design-review.md`, groups 1 and 2. Screenshot numbers like `[28]`
refer to `.claude/design-reviews/2026-12-18/screens/`.

**Stakes:** high: chat Delete removes Claude's session files, which can't be undone; the export rewrites committed files on a PR branch; the template text changes.

## The user's requests (verbatim, 2026-12-18)

> now go ahead and do the review of all the screens we have take screenshots, and everything so that you don't need to go
> again and again and run the app to see see how it looks, we need to do the design review of our app in terms of ui and
> ux, where we can improve , find inconsistencies in the ui, remove stale things not needed, add missing things,

> any other change you think we should do visisually to make our app look better

> yes, please and also on the usage page also i don't like that page, like the chart is too big, like everything feels to
> raw and not polished

> here are my picks
> new chat v2
> settings v1
> sidebar v1
> usage v1 with two charts in one row (cost and tokens)
>
> for the chat panel, i would like our current UI, but in the current there are two points that is it is like an overlay
> over the chat content and also the task steps should be by default visible in the overview tab

**Interview answers this plan set rests on:**
- Everything goes into 4.1.0, in four plans (A fixes, B foundation, C screens, D Settings and lists), built in order.
- All five review groups are in.
- The chat panel stays floating but never overlaps the chat.
- The task steps go at the top of the Overview, and the Task row and tab are removed.
- The Usage charts show cost and tokens per day, with tokens stacked.
- Delete removes the chat and its transcript.
- "Update it" updates legacy installs.
- Sidebar groups are ordered by latest activity.

## Alternatives considered
- **Delete only hides the chat:** rejected by the user in favour of removing the transcript.
- **Refusing legacy installs with a better message:** rejected by the user; they are updated.
- **Keeping the usage-limit banner global, with parsed text:** rejected. The review found that a global persistent banner
  is the problem.

## Assumptions (to check)
- A project chat's Claude session file is at the direct path that `transcript.mjs` `findTranscript` resolves, and its
  `<sessionId>/` folder holds subagents and tool results.
- Known hashes start at 1.0.0, so pre-1.0 installs are identified by path, not by hash (see the amendments).
- Claude's usage-limit text comes in at least two forms:
  - `"<message>|<epoch seconds>"` (the test fixture; not a real capture);
  - "You've hit your 5-hour limit · resets 5:40pm (Asia/Calcutta)", **seen in this project's own session on
    2026-12-18**.

## Rollback
Revert the commit. Deleted transcripts can't be restored; Delete always asks for confirmation first.

## Problem & Goal

The first-run screenshots show bugs, stale wording left over from the CLI split and the Settings merge, internal names
showing in the UI, and two broken flows. **Goal:** none of these remain in the desktop app. The CLI's browser UI keeps its
own wording where it differs.

## Scope

**In (desktop app; shared code only where noted):**
1. The usage-limit message.
2. Commit approval shown twice.
3. Stale wording.
4. Leaked internal names.
5. The terminal hint and "Start of chat".
6. The permission timer's tone.
7. "Update it" for old installs.
8. Chat Rename and Delete.

**Out:**
- The panel opening by default, the Jira compact state, and New chat layout: plan C.
- Settings tab names and the Maintenance rename: plan D.
- Any change to what guardrails do.

## Behavior

### 1. Usage limit `[28] [30] [31] [45] [63]` (bug)
- **Server parsing:** the server parses Claude's usage-limit result text, in `cli/src/ui/chat.mjs` ~333 and
  `stream.mjs`, in both forms listed in Assumptions (`|epoch` and "resets 5:40pm (zone)"; see F1-5).
  - **Fields:** the banner record gets `resetAt` (an ISO string, or null when neither form parses) and `text`. The text
    is the message without any `|epoch` part. The record is also saved on the chat (F2-1).
  - **When the time is past:** once `resetAt` has passed, the server drops the banner.
- **UI, no global banner in the app:** the usage limit no longer renders as a global banner above the header (`banners.tsx`).
  - **In the chat it happened in:** an amber notice (not red) at the bottom of the transcript reads: "You've hit your
    Claude usage limit. It resets at 5:40 pm." That's the local time, with the date added when it isn't today. Without a
    reset time it reads "…It resets soon." It has a **Dismiss** button, and the dismissal is remembered per chat in
    localStorage.
  - **On the New chat screens** (project and No folder), while the limit is active: one slim amber line above the composer
    reads "You're at your usage limit until 5:40 pm."
  - **Other chats:** no notice.
- **The CLI's browser UI** keeps today's banner, but with the parsed text and time.

### 2. Commit approval shown twice `[40]` (bug); the binding rule is in the amendments (R1-3 and fresh review R1-4)
When a pending prompt is shown as a card in the decision dock (composer area), the panel's `ApprovalBar`
(`components/approval-bar.tsx`, used in `chat-page.tsx`) is not rendered for that same prompt. The exact rule is F1-4: the
ApprovalBar is hidden only while the decision dock is rendered, and stays at `full` panel size and on the phone.

### 3. Stale wording
| Where | Today | Becomes |
|---|---|---|
| `cli/templates/shipline/bin/lib.mjs:2616`, `stage.mjs:538` (template text, all modes) | "…rails.X in .shipline/config.yml (or Setup, Guardrails)." | "…rails.X: in the Shipline app, Settings > Workflow > Guardrails; with the CLI, .shipline/config.yml." |
| New chat description (project) `[15]` | "This runs your own installed claude in this checkout, with the repo's Shipline hooks." | Removed in the app. New chat v2 (plan C) has no description line. |
| Workflow > Plans toggle `[48]` (`pages/setup/config-form.tsx`) | "(they stay in the task folder under ~/.shipline)" | In the app: "(they stay in Shipline's task folder on this Mac)". The CLI is unchanged. |
| General > Appearance `[46]` (`pages/setup/appearance-card.tsx`) | "Light/dark is saved in this browser." | In the app: "Palette, theme and editor apply to every project in the app." |
| Phone access `[51]` (`pages/setup/phone-access.tsx`) | Two lines repeating the Tailscale instruction, ending with "…then reload this page." | One line: "Tailscale isn't connected. Open the Tailscale app and sign in, then try again." |
| Phone tab bar `[63]` (`components/mobile-tab-bar.tsx`) | "Setup" | "Settings" in the app, and the tab opens Settings. The browser UI keeps "Setup". |

### 4. Leaked internal names
- **Tool rows:** tool rows for Shipline's own tools use plain labels (`pages/chat/timeline.ts`).
  - `mcp__shipline_ui__request_project` reads "Asked to create a project".
  - `mcp__shipline_ui__commit_workflow` reads "Asked to commit the workflow".
  - Any other `mcp__<server>__<tool>` shows "<tool> (<server>)" with underscores turned into spaces.
- **Background-task notices:** in the transcript (`notices.tsx`), the line links to that task's Background tab and shows
  the task's description, from the background list, when it's known. The fake claude's fixture summary uses a description
  like real Claude does, not an id (`cli/test/fixtures/fake-claude.mjs`, `streams/background-task.jsonl`).
- **Guard denials** `[27]`: the "PreToolUse:Bash hook error:" prefix (and other `<Hook>:<Tool> hook error:` prefixes) is
  stripped before display (`notices.tsx`).
- **Commands card** `[53]` (`pages/setup/machine-setup.tsx`): "stage.mjs check (the Test step) runs only these." becomes
  "The Test step runs these." The Dev server help drops "stage.mjs check never runs it."
- **"machine":**
  - The badge on project cards (`pages/overview/overview-page.tsx`) is removed in the app.
  - The " · machine" suffix in the project picker (`components/project-picker.tsx`) is removed in the app.
- **Guardrails** (`pages/setup/guardrails-section.tsx`): the help text "(needs Read in the hook's matcher)" is removed.

### 5. Terminal hint and "Start of chat"
- **The terminal hint:** "Chats you start in a terminal or an IDE aren't listed here. Got it" (`chat-page.tsx:228` area)
  isn't shown in the app.
- **"Start of chat":** the divider (`message-list.tsx`) is removed everywhere.

### 6. Permission and question timer `[23] [25] [40] [43]`
- **When it shows:** the auto-deny countdown (`permission-card.tsx`, the question card and the project card) shows only in
  the last 2 minutes.
- **Wording:** it reads "No answer in 1:59 → Deny", or "→ Not now" for the project card, in muted text, and turns amber
  under 30 s.

### 7. "Update it" for old installs `[19] [42]` (bug); the binding rule is in the amendments (R1-1 and fresh review R1-1)
- **Legacy installs are updated, not refused:** `cli/src/ui/workflow-export.mjs` `planExport` treats a repo with
  `.shipline/config.yml` and no `.shipline/bin/VERSION` as a **legacy install to update**.
  - **Replaced:** Shipline's own files (`.shipline/bin/*.mjs`, the Shipline hooks in `.claude/settings.json`, the Shipline
    skills, and agent files that match a known shipped hash). The same "known" check `upgrade.mjs` uses for legacy repos
    applies.
  - **Kept:** `config.yml` and `rules.md`, unless the replace box is ticked. Agent files that don't match a known hash are
    kept and noted.
- **Mode:** the plan's `mode` is `'update'`.
- **Still refused:** only a true collision, where a file to create exists, isn't Shipline's, and isn't a known Shipline
  file.

### 8. Rename and Delete in the chat ⋯ menu `[41]`
- **Rename:** an inline title edit in the chat header, or a small dialog.
  - **Route:** `PATCH /api/chats/:id` with `{ title }` (1–120 characters, trimmed). It updates `sessions.json`
    (`cli/src/ui/sessions.mjs`) and sends the `chats` SSE.
  - **Folderless chats:** they rename through the same route on their `chat-<id>` repo.
- **Delete:** a confirm dialog: "Delete this chat? Its conversation is removed from Shipline and from Claude's history on
  this Mac. Code changes in the repo stay."
  - **Route:** `DELETE /api/chats/:id`. It:
    1. stops the chat if it is running;
    2. removes it from `sessions.json`;
    3. deletes Claude's session file for it (the direct path only, never a search, as with folderless delete), together with
       its `<sessionId>/` folder of subagents and tool results;
    4. removes the chat's worktree when it has one and it is clean. A dirty worktree is kept, and the answer says so.
  - **After deleting:** the UI goes to New chat.
  - **Folderless chats:** they keep their existing `DELETE /api/chats-folderless/:id`, and the menu item calls it.
- **Phone:** a paired phone may rename but not delete (403 `laptop-only`).

### Review amendments (round 1, binding where they differ from the text above)
- **"Update it" (R1-1).** The user decided on 2026-12-18 to keep updating pre-1.0 installs (`config.yml` without
  `VERSION`).
  - **How pre-1.0 installs are updated:** there are no known hashes for them, so Shipline's files are identified **by
    path** and replaced:
    - `.shipline/bin/*.mjs`;
    - the hook entries in `.claude/settings.json` that contain `HOOK_MARK` (`.shipline/bin/`);
    - `.claude/skills/shipline-*/`;
    - the CLAUDE.md Shipline block.
  - **Kept, and listed as "kept" in the preview:** `config.yml`, `rules.md` and **every** agent file, since edits can't
    be detected.
  - **Not routed through `upgrade.mjs`'s pre-1.0 refusal:** `workflow-export.mjs` gets its own `planLegacyUpdate`
    (R2-1). It:
    - runs the same migration steps as `planUpgrade`, reusing `upgrade.mjs` `planMigration`. That removes
      `MIGRATED_DIRS`, `MIGRATED_FILES` and the old `.github/workflows/shipline.yml`, drops `DROPPED_CONFIG_KEYS` from
      `config.yml`, and carries old rules into `rules.md` as `planUpgrade` does;
    - removes `.shipline/bin/*.mjs` scripts that are no longer shipped;
    - **writes `.shipline/bin/VERSION`**, with a `files` record for everything it wrote and an `excluded` list naming the
      agent files it kept, so later updates can tell edits apart;
    - lists kept agent files in the preview with "may reference old commands; review them".
  - **Test:** after a merged legacy update, `committedOlder` is false and a second export plans nothing.
  - **The real 3.x case is fixed and tested too:** a repo with `VERSION` 3.0.0 (`legacy-api`) goes through `planUpdate`.
    "Update it" must reach a working preview and PR for it.
  - **The screenshot fixture `tasks-app`** gets a proper `VERSION`, and a separate pre-1.0 fixture is added.
- **Usage limit, per chat (R1-2):**
  - **The record:** the server records `{ chatId, text, resetAt }` per chat, as banner id `usage-limit:<chatId>`.
  - **The transcript:** `chat-log.mjs` keeps the usage-limit result as a `notice` entry (kind `usage-limit`, with
    `resetAt`) while the chat is live. That replaces today's exclusion at lines 378–383. Surviving a rebuild is handled
    by F2-1 below, not by the live log.
  - **App-wide state:** the server keeps an app-wide `usageLimitUntil` (the latest future `resetAt` across all repo and
    folderless contexts) and sends it in `GET /api/app-info` and the `app-info` SSE (F1-2). The New chat line uses it.
  - **`isApp()` wording:** as in F1-2 (synchronous on the desktop; a phone falls back to CLI wording until app-info
    loads).
  - **After a restart:** `usageLimitUntil` is rebuilt from the chats' saved records, and the in-chat notices come back
    from them too (F2-1).
  - **Expiry:** a timer in `projects.mjs` clears `usageLimitUntil` and the per-chat banners at `resetAt`.
  - **Text without an epoch:** Claude's own text is shown as is ("…5-hour limit…"), not "resets soon".
- **Approval bar (R1-3):**
  - **Desktop and wide windows:** the panel's `ApprovalBar` is hidden when the composer's decision dock is visible, which
    it always is there.
  - **Phone:** the review panel covers the composer as an overlay, so the `ApprovalBar` stays.
- **Folderless rename (R1-4):**
  - **The scratch entry is renamed:** a new `renameScratchChat(id, title)` in `scratch-chats.mjs`, which sends the
    `chats-folderless` SSE.
  - **The route:** `PATCH /api/chats/:id` on a `chat-<id>` context calls it.
  - **"Make this a project"** then carries the new title.
- **Fixture epoch (R1-5):** `usage-limit.jsonl` uses a `{{RESET_AT}}` placeholder that the fake claude fills with now + 2h.
  A past-epoch case is added.
- **Delete (R1-6):**
  - **Where it lives:** the route is registered in `projects.mjs`, next to the existing remove-worktree handler, and
    reuses its sequence: `stopDevServersIn` → stop the chat → `removeChatWorktree` (when clean) → `dispose`.
  - **The session file:** it's found under the chat's own root, `encodePath(worktreeRoot)` for a worktree chat.
  - **A task bound to the chat** stays; it shows under Tasks in progress.
  - **A dirty worktree left without a chat** stays listed in Settings > About & diagnostics > Worktrees (plan D) with its
    Remove button.
- **Phones paired to the app (R1-7).** The user decided on 2026-12-18 that they get the app's behaviour.
  - **The signal:** `GET /api/app-info` returns `app: true` when the server runs inside the desktop app (F1-2).
  - **`isApp()`:** a new helper in `lib/desktop.ts` returns `isDesktop() || health.app`. Every "in the app" rule in this
    plan, and in B, C and D, uses `isApp()` for wording and behaviour.
  - **The bridge:** only actions that need it (folder picker, Reveal in Finder, vibrancy, login item) keep `isDesktop()`.
- **Timer wording (R1-8):** the shared `Countdown` keeps a per-card outcome:
  - "→ Deny" for permission cards;
  - "→ Skip" for questions;
  - "→ Not now" for the project card;
  - "→ Cancel" for the workflow-export card.
- **Wording that survives renames (R1-10):** the template text names no Settings tab. It reads "To change this rail:
  rails.X: in the Shipline app, Settings > Workflow; with the CLI, .shipline/config.yml."

### Fresh review amendments (binding; these override earlier text where they differ)
- **Every pre-1.0 install takes the legacy path (F1-1):** "legacy" means `isPreOne(readRepoVersion(root))`. That covers
  both no `VERSION` and a `VERSION` with `package` below 1.0.0 (for example 0.7.x).
  - **Routing:** every such repo goes to `planLegacyUpdate`.
  - **0.7-style files:** when the 0.7 `VERSION` has a `files` record, its hashes mark which of those files are unedited,
    so they're replaced. Other agent files are kept, as before.
  - **Fixtures and tests:** a 0.7-style fixture and test are added.
- **A tiny app-info answer, not `/api/health` (F1-2):**
  - **The route:** `GET /api/app-info` (new, cheap, no process spawns) returns `{ app: boolean, usageLimitUntil: string |
    null }`.
  - **SSE:** the server sends `app-info` on every SSE connect (`connectFns`) and whenever `usageLimitUntil` changes.
  - **`isApp()`:** it is `isDesktop()` synchronously on the desktop. Only a client without the bridge (a phone) waits for
    the first `app-info`, and if it fails it falls back to CLI wording rather than blocking the render.
  - **Health is untouched:** the heavy `/api/health` gains nothing. The earlier text about invalidating the health query
    and adding `app` to health is replaced by this.
- **Delete, by chat type (F1-3):**
  - **A chat in the main checkout:**
    1. `devServer.stop(chatId)` (only this chat's dev server);
    2. `ctx.chats.stop(chatId)`;
    3. remove its `sessions.json` entry;
    4. delete its session file and `<id>/` folder.

    There's **no** `stopForRoot` and **no** `dispose`.
  - **A worktree chat:** the existing `removeWorktree` sequence, then removing the entry from the shared session list
    (worktree chats live there with `worktree_id`, `chat.mjs:845`) and deleting its session file under the worktree's
    encoded path.
- **When the ApprovalBar shows (F1-4):** it's hidden only while the chat column, and so the decision dock, is actually
  rendered: on desktop with the panel compact or expanded. It stays when the panel is `full` and on the phone overlay.
- **Usage-limit formats (F1-5):** the parser handles both forms in Assumptions:
  - **`|epoch`:** `resetAt` comes from the epoch.
  - **"resets <h(:mm)>(am|pm) (<IANA zone>)":** `resetAt` is the next occurrence of that clock time in that zone (in the
    local zone when none is given).
  - **Neither parses:** Claude's text is shown as is, and `resetAt` is null, so no New chat line.
  - **The first build step:** if the builder can see a real usage-limit result in local session files
    (`~/.claude/projects/**/*.jsonl`, searched read-only for "limit"), add it as a fixture. If not, use the two forms
    above.
  - **Tests:** each form.
- **Phones can't delete folderless chats (F1-6):** `DELETE /api/chats-folderless/:id` gets `laptopOnly(who)`, and the
  Delete item is hidden on phones.
- **One detector (F1-7):** `chat-log.mjs` uses `stream.mjs` `isUsageLimit` instead of its own regex.
- **Banner side effects (F1-8):**
  - **Warning count:** usage-limit banners (id prefix `usage-limit:`) don't count toward a project's `warnings`.
  - **CLI browser UI:** it shows one usage-limit banner, the newest, not one per chat.
  - **`removeBanner`:** it includes `kind` in its event, so clients can match by kind.
- **Past reset times (F1-9):** an in-chat notice whose `resetAt` has passed reads "You hit your usage limit here
  (it has reset)." in muted text, without Dismiss.
- **The notice survives a rebuilt log (F2-1):**
  - **Why:** `chat.mjs` `buildLog` (line 176) rebuilds a chat's log from Claude's session file through
    `transcript.mjs` `readEntries`, which never sees a `result` event. It runs on app restart, when a log leaves the
    `MAX_LOGS` cache, and on every continue (`chat.mjs:821`). A notice that only lives in the live log is lost.
  - **The record:** when a chat's result is a usage limit, the server saves `usageLimit: { at, text, resetAt }` on the
    chat's `sessions.json` entry with the existing `updateChat(root, chatId, …)` (folderless chats use the same call
    with their scratch root). `at` is when the result arrived. Only the latest hit is kept per chat.
  - **The rebuild:** `buildLog` passes the record to `createChatLog`, which inserts the `usage-limit` notice after the
    last history entry whose time is at or before `at` (entries already carry times, `withTimes: true`), or at the
    end if none has a time.
  - **`resetAt` is worked out once, at `at`:** the "resets 5:40pm (zone)" form is resolved to the next 5:40 pm after
    `at`, never after the reopen. So a chat reopened the next day shows "(it has reset)".
  - **The app-wide `usageLimitUntil` after a restart:** the server rebuilds it from the saved records with a future
    `resetAt` (replacing "starts empty until the next limit result").
  - **Synthetic limit messages in the session file:** if the first build step finds that Claude also writes the limit
    text into the session file as an assistant message, `readEntries` turns that message into nothing (the saved
    record already shows the notice), so raw `|epoch` text never appears. If no capture exists, this case isn't built.
  - **Test:** a chat hits the limit (fake claude), the log is rebuilt (`buildLog` again, as after a restart), and the
    notice is still there with the same `resetAt`; a second test sets the clock past `resetAt` and gets the "has
    reset" wording.

## Files to Touch
- `packages/cli/src/ui/chat.mjs`, `packages/cli/src/ui/stream.mjs`: modify. Parse the usage-limit text and `resetAt`;
  expire the banner.
- `packages/ui/src/components/banners.tsx`: modify. No usage-limit banner in the app.
- `packages/ui/src/pages/chat/notices.tsx`: modify.
  - The usage-limit notice in the chat.
  - The background-notice link.
  - Strip the hook-error prefix.
  - No terminal hint in the app.
- `packages/ui/src/pages/chat/chat-page.tsx`: modify.
  - The ApprovalBar hidden only while the decision dock is rendered (F1-4).
  - The usage line on New chat.
  - The Rename/Delete wiring.
- `packages/ui/src/pages/chat/chat-top-bar.tsx`: modify. ⋯ menu Rename and Delete, and the inline rename.
- `packages/ui/src/pages/chat/message-list.tsx`: modify. Remove "Start of chat".
- `packages/ui/src/pages/chat/timeline.ts`: modify. Plain labels for MCP tools.
- `packages/ui/src/pages/chat/permission-card.tsx`, `question-card.tsx`, `project-card.tsx`: modify. The timer rule and
  wording.
- `packages/ui/src/pages/chat/no-folder-new-chat.tsx`: modify. The usage line.
- `packages/ui/src/pages/setup/config-form.tsx`, `appearance-card.tsx`, `phone-access.tsx`, `machine-setup.tsx`,
  `guardrails-section.tsx`: modify. Wording.
- `packages/ui/src/components/mobile-tab-bar.tsx`: modify. "Settings" in the app.
- `packages/ui/src/pages/overview/overview-page.tsx`, `packages/ui/src/components/project-picker.tsx`: modify. No
  "machine".
- `packages/ui/src/lib/api.ts`, `packages/ui/src/lib/types.ts`: modify. Rename/delete calls; `resetAt` on the banner.
- `packages/cli/src/ui/chat-routes.mjs`: unchanged (the routes live in `projects.mjs`; see the amendments).
- `packages/cli/src/ui/sessions.mjs`: modify. `renameChat`.
- `packages/cli/src/ui/workflow-export.mjs`: modify. Update legacy installs.
- `packages/cli/templates/shipline/bin/lib.mjs`, `stage.mjs`: modify. The rail-change wording.
- `packages/cli/src/known-hashes.json`: modify (generated). Re-record the 4.1.0 hashes. Remove only hashes recorded for
  4.1.0 that no released version shipped. Never touch 4.0.0 or earlier.
- `packages/cli/test/publish.test.mjs`: modify, if the 4.1.0 changed-template list changes.
- `packages/cli/test/fixtures/fake-claude.mjs`, `packages/cli/test/fixtures/streams/background-task.jsonl`: modify.
  A realistic summary.
- **Tests:**
  - `packages/cli/test/ui/chat.test.mjs` (or a new `chat-delete.test.mjs`): rename (validation, SSE); delete (running chat
    stopped, session file and folder deleted, another chat's file untouched, dirty worktree kept, phone 403).
  - `packages/cli/test/ui/workflow-export.test.mjs`: a legacy install becomes an update, keeps config and rules, keeps
    unknown agents.
  - A usage-limit parse test: `|epoch`, "resets 5:40pm (Asia/Calcutta)", and neither form.
  - A usage-limit rebuild test (F2-1).
  - The guard wording tests where they assert the old text.
- `packages/desktop/CHANGELOG.md`: modify.

- **Added in review:**
  - `packages/cli/src/ui/chat-log.mjs`: keep the usage-limit notice; accept a saved `usageLimit` record on rebuild
    (F2-1).
  - `packages/cli/src/ui/projects.mjs`: `usageLimitUntil` (rebuilt from saved records at start) and its expiry;
    `GET /api/app-info` and the `app-info` SSE (F1-2); the Delete route.
  - `packages/cli/src/ui/scratch-chats.mjs`: `renameScratchChat`.
  - `packages/cli/src/upgrade.mjs`: export `planMigration` (R3-1). In the preview, a pre-1.0 repo's old CI workflow, which
    `planMigration` keeps when its hash is unknown, is listed as kept.
  - `packages/ui/src/lib/desktop.ts`: `isApp()`.
  - `packages/cli/src/ui/http.mjs` (or wherever `laptopOnly` is applied), `projects.mjs`: `laptopOnly` on folderless
    delete; the `/api/app-info` route and `app-info` SSE.
  - `packages/ui/src/lib/events.ts`, `packages/ui/src/lib/queries.ts`: the `app-info` query and event.
  - `packages/ui/src/pages/chat/decision-dock.tsx`: the per-card countdown outcome.
  - `packages/cli/test/rails.test.mjs`, `packages/cli/test/fixtures/streams/guard-denial.jsonl`: the new rail text.
  - `packages/cli/test/fixtures/streams/usage-limit.jsonl`: `{{RESET_AT}}`.
  - `packages/desktop/scripts/screens.mjs`: the tasks-app `VERSION`, a pre-1.0 fixture, and capture of "Update it" on
    legacy-api.

## Edge cases
- **Usage limit without a pipe:** the plain text shows and `resetAt` is null.
- **Two chats hit the limit:** each gets its own notice.
- **Deleting the chat that's open in another window or on the phone:** that client gets the `chats` SSE and moves to New
  chat with a toast.
- **Deleting while a dev server runs for that chat:** the dev server stops: `stop(chatId)` for a main-checkout chat, the worktree's own stop for a worktree chat (F1-3).
- **Renaming to an empty title:** 400 `bad-title`.

## Constraints
- No new dependencies.
- The CLI's browser UI keeps its wording where this plan says app-only.
- Template changes stay compatible with Node 18.

## Verification
- **Automated:** the tests above, `pnpm test:cli`, the UI `tsc` and `pnpm format:check`.
- **Visual:** `pnpm desktop:screens`, then compare `[23] [25] [27] [28] [31] [40] [41] [42] [46] [48] [51] [53] [63]`.

## Open Questions
None.

## Review log

### Round 1 (reviewer verdict: changes needed)

| ID | Severity | Finding | Response |
|---|---|---|---|
| R1-1 | blocker | "Update it" fixed the wrong case; there's no pre-1.0 update path | **Fixed:** a path-based `planLegacyUpdate` for pre-1.0 installs (the user confirmed); the real 3.x case is tested; fixtures fixed. |
| R1-2 | major | The usage-limit record has no chat id and doesn't survive a restart | **Fixed:** per chat in the transcript; app-wide `usageLimitUntil` in `/api/health`; expiry timer. |
| R1-3 | major | Removing the ApprovalBar breaks phone approvals | **Fixed:** hidden only while the dock is visible; kept in the phone overlay. |
| R1-4 | major | Folderless rename doesn't change the shown title | **Fixed:** `renameScratchChat` and the SSE. |
| R1-5 | minor | The fixture epoch is in the past | **Fixed:** `{{RESET_AT}}` plus a past case. |
| R1-6 | minor | Delete's placement and scope are vague | **Fixed:** in `projects.mjs`, reusing the remove-worktree sequence; task and dirty-worktree handling stated. |
| R1-7 | question | Do phones get app behaviour? | **Answered by the user:** yes; `app` in `/api/health` and `isApp()`. |
| R1-8 | minor | Shared `Countdown` wording | **Fixed:** a per-card outcome; `decision-dock.tsx` added. |
| R1-9 | minor | Missing test files | **Fixed:** added. |
| R1-10 | minor | The template text names tabs that plan D renames | **Fixed:** the wording names no tab. |

### Round 2 (reviewer verdict: changes needed, for R2-1)

The reviewer accepted the user's decisions on R1-1 and R1-7 and confirmed the other fixes in the plan.

| ID | Severity | Finding | Response |
|---|---|---|---|
| R2-1 | major | The pre-1.0 update writes no `VERSION` and skips the migrations | **Fixed:** reuse `planMigration`, remove unshipped scripts, write `VERSION` with `files` and `excluded`, and test that `committedOlder` clears. |
| R2-2 | minor | No `health` SSE event exists; `isApp()` flashes before health loads | **Fixed:** invalidate the health query on usage-limit banners; wait for health before app wording. |
| — | minor | A stale Files to Touch entry for `chat-routes.mjs` | **Fixed.** |

### Round 3 (reviewer verdict: minor only)

| ID | Severity | Finding | Response |
|---|---|---|---|
| R3-1 | minor | `planMigration` isn't exported; `upgrade.mjs` missing from Files to Touch | **Fixed:** added; the preview lists an unknown old CI file as kept. |

First reviewer stopped. The stakes are high, so a fresh review follows.

### Fresh review, round 1 (verdict: changes needed)

| ID | Severity | Finding | Response |
|---|---|---|---|
| F1-1 | major | 0.7.x installs (with `VERSION`) still dead-end | **Fixed:** "legacy" means `isPreOne`, including 0.7 `VERSION` files; fixture and test. |
| F1-2 | major | `/api/health` is heavy and not loaded at start | **Fixed:** a tiny `/api/app-info` plus SSE; `isDesktop()` synchronous on the desktop; no blocking. |
| F1-3 | major | The delete sequence harms main-checkout chats | **Fixed:** split by chat type; no `stopForRoot` or `dispose` for the main checkout. |
| F1-4 | major | The dock isn't visible at full size | **Fixed:** the ApprovalBar is hidden only while the dock is rendered. |
| F1-5 | question | The usage-limit format is unverified | **Answered with evidence:** a real "resets 5:40pm (Asia/Calcutta)" form was seen in this session; both forms are parsed, plus a capture if local files have one. |
| F1-6 | minor | Phones can delete folderless chats | **Fixed:** `laptopOnly`. |
| F1-7 | minor | Two detectors | **Fixed:** `isUsageLimit` in both places. |
| F1-8 | minor | Banner side effects | **Fixed:** not counted as warnings; the CLI shows the newest; `kind` on remove. |
| F1-9 | minor | Leftover contradictions; past reset times | **Fixed:** pointers and Assumptions corrected; past-reset wording. |

### Fresh review, round 2 (verdict: changes needed)

| ID | Severity | Finding | Response |
|---|---|---|---|
| F1-1–F1-8 | — | Checked in the plan | Reviewer confirmed all fixed; F1-5 answer accepted. |
| F2-1 | major | The usage-limit notice is lost whenever the log is rebuilt from the session file, so "(it has reset)" never shows | **Fixed:** the hit is saved on the chat's `sessions.json` entry (`usageLimit: { at, text, resetAt }`) and merged into rebuilt logs; `resetAt` resolved from `at`; `usageLimitUntil` rebuilt at start; rebuild test. Verified `buildLog` (chat.mjs:176) reads only the transcript. |
| F2-2 | minor | Stale lines contradict the amendments | **Fixed:** Files to Touch (`app-info`, ApprovalBar), the dev-server edge case, the first Assumptions bullet, and the parse test now match. |

### Fresh review, round 3 (verdict: minor only)

| ID | Severity | Finding | Response |
|---|---|---|---|
| F2-1, F2-2 | — | Checked in the plan | Reviewer confirmed both fixed. |
| F3-1 | minor | Older body text still described the health-based design and the `|epoch`-only parse | **Fixed:** Behavior §1 and §2, the R1-2 bullets and R1-7 now point to `/api/app-info`, both formats, F1-4 and F2-1. |

Fresh reviewer stopped at `minor only`. Review finished.
