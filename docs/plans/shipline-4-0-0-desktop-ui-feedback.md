# Shipline 4.0.0 desktop app: UI feedback backlog

**Status:** Noted, not planned and not fixed. Each item needs a planning pass (feature-planner) before any work.
**Source:** the user's first real use of the production build, 2026-12-15.

## 1. The toast message UI

**Status:** planned in shipline-4-0-0-ui-fixes-a.md.

- **What we saw** (screenshot 2026-12-15, 3:20 PM): after "Always allow in this repo", the success toast prints the whole
  allow rule. Here that was a ~300-character compound Bash command (`Bash(cd …/rts-saas-frontend && git remote -v | head
  -2; git ls-remote … ; git log --oneline -3)`).
- **Problems:**
  - The toast grows to about 10 lines of wrapped text.
  - The command is set in the body font, not monospace.
  - Lines break mid-token (`rts-` / `saas-frontend`, `git log --` / `oneline -3`).
- **To decide when planning:** a fixed-height toast with the rule truncated or abbreviated ("Always allowed in this repo:
  Bash(cd …)"); where the full rule is shown (a "View" link, or Settings / the repo's allow list); monospace for commands;
  and whether all long toasts across the app get the same treatment.

## 2. A long prompt breaks the input field

**Status:** planned in shipline-4-0-0-ui-fixes-a.md.

- **What we saw:** when the prompt is too big, the chat composer's layout breaks.
- **Not yet reproduced or pinned down.** Before planning, capture a screenshot and the prompt size. Check whether it is
  height growth (no max height, no inner scroll), horizontal overflow from long unbroken text or pasted code, or the
  send/toolbar row being pushed out.
- **Expected:** the composer grows to a max height and then scrolls inside; the toolbar row stays fixed; long tokens wrap.

## 3. The Settings page layout

**Status:** planned in shipline-4-0-0-ui-fixes-c.md.

- **What we saw:** the new Settings page (General, Accounts & tools, Shipline rules & config) needs a better layout.
- **To decide when planning:** the specific complaints. Possible directions: a left section list like macOS System
  Settings / Claude desktop, consistent row alignment, a width that suits a desktop window, and how the rules & config
  editor sits on the page.

## 4. Better use of space now that it's an app

**Status:** planned in shipline-4-0-0-ui-fixes-c.md.

- **What we saw:** the UI was laid out for a browser tab and a phone. In a desktop window it wastes space.
- **To decide when planning:**
  - which pages first (overview, chat, setup, settings);
  - a wider max content width, or a fluid layout with panes;
  - the sidebar width and collapse behaviour;
  - denser lists and cards;
  - the title-bar area now that the traffic lights sit inside the window.
- The browser and phone layouts must keep working.

## 5. Bug: Live review and Usage don't see projects opened in the app

**Status:** planned in shipline-4-0-0-ui-fixes-a.md.

- **What we saw** (screenshot 2026-12-15, 3:32 PM): Live review shows "This task or chat no longer exists." for a chat in
  coding-platform, even though the chat is listed in the sidebar.
- **Cause (confirmed):** projects opened in the app (machine setup) are recorded only in
  `<SHIPLINE_HOME>/machine/repos.json`, and the app's `projects.json` is empty. The sidebar and All projects merge both
  lists (`ui/projects.mjs`). Live review and Usage read only `projects.json`:
  - `packages/cli/src/ui/usage/index.mjs`, `listRepos()`, which reads `readRegistry()` only;
  - `packages/cli/src/ui/live-review.mjs`, which uses `listRepos()` and has a second `readRegistry()` read.

  So Live review answers 404 `unknown-repo`, which the page shows as "no longer exists".
- **Affected:** Live review for every app-opened project. Most likely the Usage per-project breakdown too (same function).
  CLI users are not affected.
- **Fix direction:** `listRepos()` and the second registry read in `live-review.mjs` also include `readMachineRepos()`,
  as `projects.mjs` does. Add a test with a machine-opened project for both Live review and Usage, and add a smoke step
  that opens Live review for the chat the smoke already starts.
- **Note:** this is a functional bug, not a UI preference. It can be fixed without the planning pass the other items need.

## 6. Idea: warn when Claude works outside the chat's repo

- **Seen 2026-12-15:** a test brief for another repo was pasted into a coding-platform chat, and Claude `cd`-ed into
  `rts-saas-frontend`. The header and the Changes panel kept showing coding-platform (correctly), with no sign that the
  work was happening elsewhere.
- **Possible:** a notice in the chat when Bash commands run in another git repo, or the full folder path in the chat header.
  Not requested yet; noted only.

## 7. The chat scrollbar sits mid-window

**Status:** planned in shipline-4-0-0-ui-fixes-a.md.

- **What we saw** (screenshot 2026-12-15, 3:35 PM): the chat's scrollbar is in the middle of the window, at about 1920 px
  of a 2380 px-wide view. It sits between the conversation and the Changes card, beside a thin vertical line, and stops
  above the composer.
- **Cause (from the layout):** the message list's scroll box (`pages/chat/message-list.tsx`) ends where the right-side
  panel column begins. That column keeps its full width even though the Changes card uses only its top ~200 px, so the
  scrollbar lands in the middle of the screen next to mostly empty space.
- **To decide when planning:** the scrollbar at the window's right edge (the panel floating over the transcript), or the
  panel column visibly owning its space; and whether the scroll area runs the full height behind the composer.

## 8. Chat navigation bars (the ticks left of the chat)

**Status:** planned in shipline-4-0-0-ui-fixes-b.md.

The user reports these as broken (2026-12-15). The current behaviour is in `pages/chat/minimap.tsx`:

- **Clicking jumps wrong:** a tick should land exactly on its message, not land and bounce, and the lit tick should
  track the message being read. Today "current" is the last message that starts above the top third of the view, so the
  last short messages may never light up. Clicking scrolls smoothly to 16 px above the anchor; check whether the
  stick-to-bottom logic or late-loading content moves it afterwards.
- **Missing older messages:** only loaded user messages get a tick (`anchors` comes from the loaded items). Older
  history that is paged in on scroll-up has no tick, so the bar can't reach it.
- **Hover preview and keyboard:** the preview is one truncated line (`max-w-52 truncate`). Wanted: a fuller preview,
  plus keyboard shortcuts for the previous/next message.
- **Not reported, but seen in the code:** the ticks are evenly spaced (not placed by position in the chat), and the bar
  sits at the far left edge of the chat area, about 300 px from the conversation column. Raise these when planning.

## 9. A taller chat header with session info

**Status:** planned in shipline-4-0-0-ui-fixes-b.md.

- **Asked (2026-12-15):** increase the chat header's height and show the session's running time, cost and other info
  there.
- Today the cost and turn info sit as a small line under the last message ("This chat: $1.18 · Last turn: 158.9 s, 12
  turns"), and the context use sits in the composer ("27%").
- **To decide when planning:**
  - which fields (elapsed or running time, cost, turns, context %, model, tokens);
  - live updating while a turn runs;
  - what moves out of the line under the messages;
  - how it fits with the existing header items (branch, PR, code, Live review, menu, panel toggles);
  - the phone layout.

## 10. No sign of what running agents are doing

**Status:** planned in shipline-4-0-0-ui-fixes-b.md.

- **Asked (2026-12-15):** when one or more agents (subagents) are running, the UI gives no indication of what is
  happening.
- Today a chat shows a collapsed summary line such as "Used ToolSearch, ran 4 commands, used Claude Docs, ran an agent"
  and a spinner, with nothing about each agent's progress.
- **To decide when planning:**
  - a live list of running agents (name or type, what it's doing now, elapsed time, maybe tokens or cost);
  - where it shows (inline in the transcript, the header from item 9, or the side panel);
  - background agents that outlive a turn;
  - parallel agents;
  - what the stream-json events expose for subagent progress. Check this first: it bounds what can be shown.

## 11. Preview sets itself up automatically

- **Status:** planned in `shipline-4-0-0-ui-fixes-d.md`.

- **Asked (2026-12-15):** when a chat first runs, or whenever a session tries to start the local dev server, the Preview
  should be set up automatically.
- **How it works today** (`packages/cli/src/ui/dev-server.mjs`, `packages/ui/src/components/preview-pane.tsx`):
  - The Preview tab runs the repo's `commands.dev` in the chat's checkout, one server per chat. It finds the URL the
    server prints and embeds it if the page allows framing.
  - Its header says "nothing starts by itself": the user presses Start in the Preview tab.
  - When Claude starts a dev server itself through Bash (`npm run dev` and similar), Preview knows nothing about it. You
    get two servers or a port clash, and no preview.
  - For app (machine-setup) repos, `commands.dev` comes from per-repo auto-detection. It may be missing or wrong.
- **To decide when planning:**
  - **Trigger:**
    - start Preview on the chat's first turn;
    - start it when Claude runs a command that matches `commands.dev`, or a known dev command;
    - or adopt a server Claude already started, by picking up its URL from the Bash output or a listening port, instead
      of starting a second copy.
  - **Steering Claude:** route Claude's own dev-server starts to Preview: a hook or rule telling Claude to use the
    Preview's server, or a guardrail that redirects or blocks a second copy.
  - **When it can't work:** what happens when `commands.dev` is missing or fails (a setup prompt to confirm the command).
  - **Lifecycle:** auto-stop when the chat ends, and ports when parallel chats or worktrees each want a server.
  - **Visibility:** the Preview tab opens on its own, or shows a badge.
- **Related:** item 10 (indication of what is running), and the run-app work moved out of 3.1.0 (memory
  "demo-feedback-3-1-0").

## 12. A normal chat shouldn't need a folder, and a parent folder shouldn't be offered git

- **Status:** planned in `shipline-4-0-0-folderless-chats.md` (built there; see its Verification).
- **Asked (2026-12-16):** to have a normal chat in the app you must select a folder, and when you pick a root or a parent
  folder it offers to initialize git there, which is wrong.
- **Split into two:**
  - Offering git in the home folder, the disk's root, system folders and folders of repos is fixed separately
    (`packages/cli/src/ui/git-init-safety.mjs`).
  - A chat without a folder is the plan above: chat first, and when the work turns to building something the app offers to create
    a named project folder (with git) and carries the conversation there.

## 13. Parallel (worktree) chats never work for app repos

- **Status:** planned in `shipline-4-0-0-app-worktree-chats.md` (built there; see its Verification).
- **Asked (2026-12-16):** a second chat while one runs should get its own worktree in the app, but the check demanded
  Shipline committed in the repo, which an app repo never has.
- **Decided:** leave out a "commit the Claude setup" option; app-repo worktrees are recorded in `machine/repos.json`, not the
  shared registry; in an app repo a new chat goes to a worktree only while another chat runs.
