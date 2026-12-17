# Shipline 4.0.0, plan B: chat navigation, a two-row header with session details, and agent activity

**Status:** Approved (2026-12-15)
**Release:** inside 4.0.0 (unreleased; branch `release/4-0-0`, uncommitted). Builds **after** plan A
(`shipline-4-0-0-ui-fixes-a.md`), which also changes `chat-page.tsx` and `message-list.tsx`.
**Source:** backlog `docs/plans/shipline-4-0-0-desktop-ui-feedback.md`, items 8, 9 and 10.

## Problem & Goal

- **Item 8: the navigation ticks left of the chat (`pages/chat/minimap.tsx`) are unreliable.**
  - Clicking a tick can land on the wrong message.
  - Messages that haven't loaded yet have no tick.
  - The hover preview is one truncated line.
  - There is no keyboard way to move between your messages.
- **Item 9: the session's numbers are hard to see.** Cost and tokens sit in a small line under the last message
  (`ChatUsageLine` in `notices.tsx`), and the running time isn't shown at all.
- **Item 10: running agents are a black box.** The UI says "Running an agent" (`working-indicator.tsx`) and afterwards
  "Ran an agent" (`timeline.ts`). Their steps are dropped (`chat-log.mjs` skips every event with `parent_tool_use_id`),
  and background agents are invisible once the turn ends.

Goal: you can always see where you are in a chat and jump anywhere. You see what the session has cost and how long
it has run. You can see what every agent is doing, live and afterwards.

## Scope

### In

**Item 8, navigation ticks:**

- A tick for **every** message you sent in the chat, loaded or not.
- Clicking jumps **exactly** to that message (loading earlier history first if needed).
- The lit tick matches the message on screen.
- The hover preview shows the first 3 lines and the time sent.
- **Alt+↑ / Alt+↓** jump to your previous / next message when the cursor isn't in the message box.
- Tick spacing and the bar's position stay as they are (not requested).

**Item 9, a two-row chat header:**

- Row 1 is today's header (title, repo, branch, PR, code, Live review, menu, panel toggles).
- Row 2, in smaller text and live, shows:
  - **running time:** a live timer for the current turn while Claude works, and the chat's total working time when idle;
  - **cost:** this chat's total, subagents included;
  - **tokens in · out:** in = all input including cache reads and writes, with a hover breakdown of new, cache read and
    cache write; out = output tokens;
  - **agents:** "2 agents running" while any run; clicking it opens the Agents tab.
- The line under the last message ("This chat: … · Last turn …") is removed. The "Open usage" link moves into row 2.
- On a phone the header stays one row; tapping the title opens a small sheet with the same details.

**Item 10, agent activity:**

1. **A grouped live card in the chat.** It sits where the agent(s) were started, as one "Agents (n)" card with one row
   per agent. Each row shows:
   - the agent type and its description (`qa-bug-hunter`: "QA batch 3 launch fixes");
   - what it's doing now (its latest tool call, for example "Bash: npm test" or "Read src/app.tsx");
   - its elapsed time and step count;
   - its state: running, finished, failed or stopped.

   Clicking a row expands that agent's full list of steps.
2. **Count in the header** (row 2, above).
3. **An "Agents" tab** in the right side panel (next to Changes and Preview), listing every agent of the chat, running
   ones first, each expandable the same way.
4. **Steps** show:
   - tool calls with their input;
   - each result cut to about 20 lines, with "Show all" to expand;
   - the agent's own text messages.

   They look like tool calls in the main chat.
5. **Old and terminal-started chats work too.** Steps are read from Claude Code's own agent transcripts on disk.
6. **Background agents** keep their row live after the turn ends, until they finish.

### Out

- Changing tick spacing or the minimap's position (not requested).
- Stopping or steering a single agent from the UI (only the existing chat Stop).
- Agents started by agents (spawn depth above 1). They are listed under their parent agent's steps as a step, not as
  their own row.
- Context % and model/effort in the header: they stay in the message box, as now.
- Item 6 (working outside the chat's repo): a later idea.

## Surface Area

### Data source for agents (CLI server)

Claude Code writes each agent's transcript to `<claude projects dir>/<project>/<sessionId>/subagents/agent-<agentId>.jsonl`,
with a `agent-<agentId>.meta.json` next to it. Seen on Claude Code 2.1.347:

```
{"agentType":"qa-bug-hunter","description":"QA batch 3 launch fixes","toolUseId":"toolu_014d…","spawnDepth":1,
 "requestShape":"background","model":"claude-sonnet-5-5","finished":true, ...}
```

- `live-review.mjs` already finds this folder (`subagents/`). Its project-dir lookup is reused, not duplicated.
- **New module `packages/cli/src/ui/agents.mjs`:**
  - `listAgents(root, sessionId)` returns `[{ agentId, toolUseId, type, description, background, model, finished,
    startedAt, lastActivityAt, steps: n, current: { tool, summary } | null, state }]`. It reads every `meta.json` plus the
    tail of each `.jsonl`.
    - `state` is `running` when not `finished` and the file changed within the last 10 minutes, `finished` when
      `finished` is true, and `stopped` when not finished but untouched for 10 minutes or the chat process has ended
      without it finishing.
    - `failed` when the agent's last tool result or final message carries an error status. If the meta or transcript
      gives no reliable failure signal, fall back to `finished`.
  - `agentSteps(root, sessionId, agentId)` returns `[{ kind: 'tool', tool, input, result, isError, at } | { kind:
    'text', text, at }]`:
    - every `result` is cut to 20 lines, with `truncated: true` when cut;
    - the first user message (the agent's prompt) is returned once as `prompt`;
    - spawn depth above 1 shows as a tool step of the parent agent.
  - Parsing is tolerant: unknown line types are skipped, and a file that doesn't exist answers `[]`.
- **Live updates.** While any agent of an open chat is running, the server re-reads `listAgents` once a second for that
  chat, only while a client has the chat open (the existing chat SSE subscription). It sends SSE `agents`
  `{ chatId, agents }` when the summary changes. Main-stream events with `parent_tool_use_id` (already received in
  `chat-log.mjs`) trigger an immediate re-read instead of waiting for the tick.
  - Those events are still **not** added to the main timeline.
- **Routes**, repo-scoped next to the chat routes:
  - `GET /api/chats/:id/agents` returns `{ agents }`;
  - `GET /api/chats/:id/agents/:agentId` returns `{ prompt, steps }`.
- **Matching an agent to its place in the chat:** a row belongs to the chat timeline item whose tool_use id equals the
  agent's `toolUseId`. The grouped card is drawn at the first `Task`/`Agent` tool call of a turn and lists every agent
  of that turn.

### Navigation ticks (CLI server + UI)

- **Server:** `GET /api/chats/:id/anchors` returns `{ anchors: [{ id, label, at }] }`. It covers every user message of
  the whole chat, from the chat log (`chat-log.mjs`'s stored entries), with the same ids the timeline uses as
  `data-anchor`. `label` is the first 3 lines, about 240 characters at most; `at` is an ISO time.
  - The list is refreshed whenever the user sends a message (SSE `anchors` with the new entry, or a refetch on the
    existing message event; the builder uses whichever event the chat page already listens to for new user messages,
    with no new event type if one exists).
- **UI `minimap.tsx`:**
  - Ticks come from the anchors query, not from loaded items.
  - **Click:**
    1. If the anchor's element isn't in the DOM, load earlier pages (the existing `loadEarlier`) until it is, or until
       history is exhausted.
    2. Then scroll so the message's top sits 16 px below the scroll box's top.
    3. While the jump is in progress, suspend the stick-to-bottom behaviour and the near-top auto `loadEarlier`, so
       neither moves the view. Release them once the user scrolls by hand.
    4. Re-measure after images and code blocks above the target finish laying out: one `ResizeObserver` callback, then
       a final correction.
  - **Lit tick:** the last anchor whose top is at or above the scroll box's top plus 1/3 of its height. When the view
    is at the bottom (within 80 px), the last anchor on screen is lit. This fixes short final messages never lighting.
  - **Hover / focus preview:** a card up to 320 px wide with the label (3 lines, wrapped) and the time ("today 3:02
    PM" / date).
  - **Keyboard:** Alt+↑ / Alt+↓ on the chat page, ignored when focus is in a text input or textarea. They jump to the
    previous / next anchor relative to the lit one, the same as a click.
  - **Reproduce first:** in a chat with more than 30 messages, some with tall code blocks or images, click each tick
    and record which land wrong, before changing anything. Add the failing cases to the a11y or a new UI check.

### Header (UI + a small server addition)

- **`packages/ui/src/pages/chat/chat-top-bar.tsx` `ChatTopBar`:** row 2 under the existing row (`text-xs
  text-muted-foreground`).
  - Fields: `⏱ <time>` · `$<cost>` · `<in> in · <out> out` · `<n> agents running` (only while > 0) · "Open usage".
  - Each field has an accessible label ("Running time 1 min 12 s").
  - The live timer updates once a second, and only while a turn runs.
- **Data:**
  - **Cost and tokens:** the existing `useChatUsage(repoId, chatId, busy)` totals (`costUsd`, `input`, `cacheRead`,
    cache write, `output`). "in" = input + cacheRead + cacheWrite.
  - **Turn timer:** starts at the current turn's start, from the chat's busy state; the client clock counts from when
    the turn began.
    - The server already marks the turn busy. It adds `turnStartedAt` to the chat state it sends, if that isn't
      already present.
  - **Chat total working time:** the sum of every `result.durationMs` in the chat log. It is added to the chat summary
    the server sends, as `activeMs`.
- **`notices.tsx` `ChatUsageLine`:** removed from under the messages on desktop and in the browser. The phone sheet uses
  the same field component.
- **`ChatTopBarMobile`:** tapping the title opens a sheet with the same fields.

### Agents UI

- **New `packages/ui/src/pages/chat/agents-card.tsx`:** the grouped "Agents (n)" card with its rows and the expandable
  steps (`agent-steps.tsx`, shared with the panel).
  - It replaces the plain "Running an agent" / "Ran an agent" treatment for `Task`/`Agent` tool calls in `timeline.ts`
    and `message-list.tsx`, for those calls only.
- **`packages/ui/src/components/task-panel.tsx`:** a new "Agents" tab beside Changes and Preview, listing all the chat's
  agents. The tab shows a count badge while agents run.
- **`working-indicator.tsx`:** while agents run, "Running 2 agents · qa-bug-hunter: Bash npm test".

## Files to Touch

**CLI (`packages/cli`)**

- `src/ui/agents.mjs` — create: `listAgents`, `agentSteps`, the state rules, tolerant parsing, and the per-chat
  re-read loop with the SSE `agents` event.
- `src/ui/live-review.mjs` — no change. `agents.mjs` imports the existing `findTranscript` directly (see Amendment 1).
- `src/ui/chat-routes.mjs` — modify: `GET /api/chats/:id/agents`, `GET /api/chats/:id/agents/:agentId` and
  `GET /api/chats/:id/anchors`.
- `src/ui/chat-log.mjs` — modify:
  - sidechain events trigger the agents re-read (still kept out of the timeline);
  - an `anchors()` accessor over the stored user entries;
  - an `activeMs` sum.
- `src/ui/chat.mjs` — modify: `turnStartedAt` and `activeMs` in the chat state or summary sent to clients (only if
  missing).
- `test/ui/agents.test.mjs` — create. A fixture `subagents/` folder holds a finished agent, a running agent (recent
  mtime), a stale unfinished agent (stopped), and a background agent. Covers:
  - the list and the states;
  - the steps with a long result (truncated);
  - a malformed line skipped;
  - a missing folder giving `[]`;
  - the routes.
- `test/fixtures/agents/` — create: the fixture transcripts and meta files. They are hand-made in the shape seen on Claude
  Code 2.1.347, and each file says so in a header comment or field.
- `test/ui/chat.test.mjs` — modify: anchors over a log with 3 user messages; `activeMs`.

**UI (`packages/ui`)**

- `src/pages/chat/minimap.tsx` — modify: the anchors query, the reliable jump (load-then-scroll, suspend
  stick/auto-load, the layout correction), the lit-tick rule, the preview card, and Alt+↑/↓.
- `src/pages/chat/message-list.tsx` — modify: expose `loadEarlierUntil(id)` and the stick/auto-load suspension to the
  minimap; render the agents card for `Task`/`Agent` calls.
- `src/pages/chat/timeline.ts` — modify: `Task`/`Agent` tool calls become an agents item, not part of the "Ran …"
  summary.
- `src/pages/chat/agents-card.tsx` — create.
- `src/pages/chat/agent-steps.tsx` — create: the step list (tool + input, a 20-line result with Show all, text).
- `src/pages/chat/chat-top-bar.tsx` — modify: row 2 and the mobile details sheet.
- `src/pages/chat/session-details.tsx` — create: the shared fields (timer, cost, tokens with the hover breakdown, agents
  count, Open usage).
- `src/pages/chat/notices.tsx` — modify: remove `ChatUsageLine` from the transcript foot (keep any helpers the fields
  reuse, moved into `session-details.tsx`).
- `src/pages/chat/working-indicator.tsx` — modify: the agents summary.
- `src/components/task-panel.tsx` — modify: the Agents tab.
- `src/lib/api.ts`, `src/lib/queries.ts`, `src/lib/types.ts`, `src/lib/events.ts` — modify: agents, agent steps,
  anchors, the SSE `agents` handling, `turnStartedAt`/`activeMs`.
- `src/pages/chat/chat-page.tsx` — modify:
  - subscribe to the `agents` event for the open chat;
  - refetch anchors when a user entry arrives (Amendment 3);
  - pass agents data to the header, the card and the panel.

**Checks and docs**

- `scripts/a11y.mjs` — modify, adding these states:
  - the two-row header idle and busy;
  - the phone details sheet;
  - the agents card collapsed, and one row expanded;
  - the Agents tab;
  - a minimap preview card open.

  Edit the file without re-running prettier on the whole file, to avoid reformatting churn.
- `docs/plans/shipline-4-0-0-desktop-ui-feedback.md` — modify: mark items 8, 9 and 10 as planned here.

## Behavior & Edge Cases

- **A chat with no agents:** no card, no tab badge, and no agents field in the header. The Agents tab says "No agents
  in this chat."
- **An agent transcript that's missing or unreadable:** the row shows type and description from the tool call input,
  plus "Steps unavailable".
- **A chat started in a terminal and opened in the app:** agents are listed from disk the same way.
- **A very long agent** (thousands of steps): the list pages in 200 steps at a time ("Show earlier steps").
- **Several agents in one turn:** one card with one row each. Agents from different turns get separate cards.
- **A background agent still running after the turn ends:** the card row stays live, and the header count and the
  Agents tab badge stay.
- **The chat stopped by the user:** unfinished agents show `stopped`.
- **Minimap:**
  - A jump target in history that was deleted or compacted away: the tick still exists, but the click scrolls to the
    oldest loaded message and shows a toast, "That message isn't available anymore."
  - Alt+↑ at the first message, or Alt+↓ at the last, does nothing.
- **Header timer:** after a reload while a turn runs, the timer resumes from `turnStartedAt`.
- **Cost unknown** (no usage rows yet): the cost and tokens fields are hidden, not shown as $0.

## Constraints

- No new dependencies.
- Agent transcripts are read-only; Shipline never writes to Claude Code's folders.
- The re-read loop runs only for chats a client has open and that have running agents, and stops when they finish or
  the client leaves.
- WCAG 2.1 AA:
  - the agent rows are buttons with `aria-expanded`;
  - the header fields have text labels;
  - the live timer is not announced every second (`aria-live="off"`, with an accessible label read on focus);
  - Alt+↑/↓ is listed in the existing keyboard-shortcuts help, if there is one.
- The same UI applies in the browser (`shipline ui`) and the desktop app.

## Verification

- **CLI:** `agents.test.mjs` and the `chat.test.mjs` additions, plus the full `pnpm test:cli`.
- **UI:** typecheck, build, `format:check`, `pnpm a11y` with the new states (0 violations).
- **Packaged app:** `pnpm desktop:dist`, then `pnpm desktop:smoke` (unchanged, still passing).
- **Manual, in the installed app:**
  1. In a chat with 30+ messages, click every tick: each lands on its message, including ones not loaded yet. Alt+↑/↓
     step through them, and the lit tick follows while scrolling and at the bottom.
  2. Hover a tick: a 3-line preview with the time.
  3. Header row 2 counts the turn live while Claude works, then shows the total. Cost and tokens update after each
     turn; hovering "in" shows the breakdown.
  4. Ask Claude to run two agents in parallel, one in the background:
     - the "Agents (2)" card updates live with each agent's current tool;
     - the header says "2 agents running" and opens the Agents tab;
     - expanding a row shows its steps;
     - after the turn ends, the background agent keeps updating until it finishes.
  5. Open an older chat that ran an agent (for example the coding-platform QA chat): its agent and steps show.
  6. Phone width: a one-row header; tapping the title shows the details.

## Open Questions

- **The meta and transcript format is Claude Code's, not a public contract.** Parsing is tolerant, and the fixtures are
  hand-made from Claude Code 2.1.347. If a later Claude Code changes the layout, agents degrade to "Steps unavailable"
  rather than breaking the chat.
- **No reliable failure signal confirmed.** `meta.json` has `finished` but no failure field. `failed` is inferred from
  an error status in the transcript, if present, and the builder records what was found.

## Amendments after the plan review (2026-12-15)

These were agreed with the user from `shipline-4-0-0-ui-fixes-b.review.md`. They override the text above where the
two differ.

1. **Finding the agent files.** There is no separate project-dir lookup in `live-review.mjs`.
   - `agents.mjs` imports the existing `findTranscript(root, sessionId)` and uses
     `path.join(path.dirname(transcript), sessionId, 'subagents')`.
   - `root` is the chat's own folder: its worktree folder for a worktree chat, else the repo root. It is the same folder
     the chat's claude process ran in.
   - No transcript found means no agents (`[]`).
2. **One state rule; no time-based guess.**
   - `listAgents(root, sessionId, { processAlive })` takes `processAlive`, a boolean `chat.mjs` passes in: the chat's
     claude process is running.
   - States:
     - `finished`: `meta.finished === true`;
     - `failed`: finished, and the transcript's last result carries an error status;
     - `running`: not finished and `processAlive`;
     - `stopped`: not finished and not `processAlive` (Stop, crash or chat end).
   - The 10-minute mtime rule above is dropped. A long, quiet background agent stays `running` while the process lives.
3. **The live wiring:**
   - `chat.mjs` passes the chat log an `onAgentActivity(chatId)` callback. `chat-log.mjs` calls it for every event
     with `parent_tool_use_id` (still kept out of the timeline), and also for each `Task`/`Agent` tool_use and its
     tool_result.
   - The callback (re)starts that chat's agents loop in `agents.mjs`: re-read at once, then every 1 s while any agent
     is `running` and a client has the chat open.
   - Changes go out with `app.hub.send('agents', { chatId, agents })` on the existing live-events channel; `sse.mjs`
     needs no change.
   - The UI refetches `GET /api/chats/:id/anchors` whenever a chat-log entry of type `user` arrives for the open chat.
     There is no new anchors event.
4. **The agents card's data.**
   - `timeline.ts` makes **one** item per turn, `{ kind: 'agents', id: <first toolUseId>, turnId, toolUseIds: string[] }`.
     A turn is the span between two user messages.
   - The item sits at the first `Task`/`Agent` call of the turn. Later `Task`/`Agent` calls in that turn add their ids
     to it instead of making a new item.
   - The card's rows are the agents whose `toolUseId` is in `toolUseIds`. If an agent has no transcript or meta yet,
     its row takes the type and description from the tool call's own input (`subagent_type`, `description`) and shows
     "Steps unavailable".
   - Agents on disk whose `toolUseId` matches no call in the chat (for example a terminal session's earlier turns) show
     only in the Agents tab, in a group "Other agents".
