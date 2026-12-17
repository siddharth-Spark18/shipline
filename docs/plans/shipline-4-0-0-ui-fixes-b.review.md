# Review: shipline-4-0-0-ui-fixes-b.md

## 1. Verdict

Ready after must-fixes (4 must-fix items, all small).

## 2. Paraphrase

**What the plan proposes.** Three changes to the chat UI inside the unreleased 4.0.0 build, to be built after plan A.

- (8) Rework the left-side navigation ticks (minimap). There is one tick per user message, fetched from a new server "anchors" endpoint, so unloaded history gets ticks. A click loads earlier pages if needed, then scrolls exactly to the message. The lit tick follows a new rule. The hover preview shows 3 lines plus the time. Alt+Up and Alt+Down move between messages.
- (9) Add a second header row showing a live turn timer, chat total working time, cost, in/out tokens and a running-agents count. The old "This chat: ..." line under the messages is removed. On phones the title opens a sheet with the same details.
- (10) Show subagent activity. A new server module reads Claude Code's own `subagents/agent-*.jsonl` and `.meta.json` files from disk and exposes list and steps routes plus a 1-second SSE re-read loop. The UI gets a grouped "Agents (n)" card in the chat, an Agents tab in the side panel, and a header count.

**How the existing system works, according to the plan.**

- `chat-log.mjs` stores chat entries and deliberately drops events that carry `parent_tool_use_id`, so agent steps never reach the timeline.
- The UI says "Running an agent" / "Ran an agent" (`working-indicator.tsx`, `timeline.ts`).
- `ChatUsageLine` in `notices.tsx` shows cost and tokens under the last message. `useChatUsage` supplies the totals.
- `live-review.mjs` already knows where the `subagents/` folder is.
- The minimap derives ticks from loaded items only. `message-list.tsx` owns stick-to-bottom and near-top auto `loadEarlier`.
- Chat routes live in `chat-routes.mjs`. SSE is already used per chat.

## 3. Must-fix

1. **Reuse claim about `live-review.mjs` is wrong or vague ("Surface Area" and "Files to Touch").**
   - The plan says the "project-dir lookup" is exported from `live-review.mjs`. That file has no such lookup. It calls `findTranscript(repo.root, sid)` (imported from elsewhere) and takes `path.dirname(file)`. `subagentCount` is a private helper.
   - The builder cannot "export the existing lookup" as written.
   - It also leaves open how worktree chats are handled. `chatCheckout` uses the worktree root, not `repo.root`, so a lookup keyed on `repo.root` can miss agents for worktree chats.
   - Fix: say `agents.mjs` imports `findTranscript` directly, name its source module, and state which root to pass (the chat's worktree root when it has one). Drop the `live-review.mjs` modify entry unless something genuinely needs exporting.
2. **The "running" and "stopped" rules are ambiguous (`listAgents`).**
   - "The chat process has ended without it finishing" has no defined source. `chatRunning` in `live-review.mjs` is private, and its lock/pid check is in the chat layer.
   - The 10-minute file-mtime rule contradicts a long-running quiet agent and the "background agent keeps updating" requirement.
   - The "chat stopped by the user: unfinished agents show stopped" rule is a different signal again.
   - Fix: define one rule. State where the "chat ended / user pressed Stop" signal comes from, and pass it into `listAgents` as an argument. Also say whether the 10-minute rule still applies while the chat is running.
3. **The SSE contract and the live loop are underspecified (`agents.mjs`, `chat-log.mjs`, anchors).**
   - The plan puts the re-read loop in `agents.mjs`, but the SSE emit and "client has the chat open" subscription tracking live in the existing chat/SSE code (`sse.mjs`, `chat.mjs`). Neither is in the Files list as touched for this.
   - Anchors say "SSE `anchors` ... or a refetch ..., whichever the page already listens to". That is a builder choice.
   - It is not stated how `chat-log.mjs` (a log module) triggers `agents.mjs` (the sidechain trigger).
   - Fix: decide the anchors refresh (refetch the anchors query on the existing user-message event). Name how the loop attaches (a start/stop function called from `chat.mjs` on SSE subscribe/unsubscribe) and add `sse.mjs` to the Files list if it must change.
4. **The agents-card placement and the `timeline.ts` model are undefined.**
   - "Drawn at the first Task/Agent tool call of a turn, lists every agent of that turn" needs a data shape. The plan does not say how `timeline.ts` defines an agents item, how later `Task` calls of the same turn are hidden, or what the matching rule is when `toolUseId` is absent from disk (the "Steps unavailable" case: where do type and description come from?). Turn boundaries and "background agent after the turn ends" are also not tied to the card.
   - Fix: state the agents item shape (`{ kind:'agents', toolUseIds:[...] }`), that later Task calls in the turn fold into it, and that agents are matched to rows by `toolUseId`, with unmatched on-disk agents added to the Agents tab only.

## 4. Optional (non-blocking)

- Dependence on plan A: both plans edit `chat-page.tsx` and `message-list.tsx`. Plan A is a hard ordering prerequisite, which is stated. The review did not read plan A, so overlap is unchecked.
- `agentSteps` returns "`prompt` once", but the signature lists only a steps array. Make it `{ prompt, steps }` consistently. The "paging 200 steps at a time" edge case has no parameter or route support (offset/limit). Either add them or drop the paging.
- `failed` has no defined signal. The Open Questions acknowledge this, so it is fine, but the UI should show a state label for the fallback.
- `activeMs` = the sum of `result.durationMs`. That excludes the in-flight turn. Say that the header adds the live timer on top, or does not.
- `turnStartedAt` and `activeMs` are "only if missing". Run a grep before the build. It is cheap and avoids a vague instruction.
- No fake-claude fixture is mentioned for the e2e check of sidechain events. Existing `test/fixtures/fake-claude.mjs` may need a sidechain event, or it is manual only.
- The "keyboard shortcuts help, if there is one" is a conditional. Check and decide.
- `session-details.tsx` and `agent-steps.tsx` are new but reasonable. The 1-second server poll with the SSE trigger is a little heavy. Acceptable given the constraint that it runs only for open chats with running agents.

## 5. Files-to-touch check

- All "modify" paths checked exist: `chat-routes.mjs`, `chat-log.mjs`, `chat.mjs`, `live-review.mjs`, `test/ui/chat.test.mjs`, the `packages/ui/src/pages/chat/*` files (minimap, message-list, timeline, notices, working-indicator, chat-top-bar), `components/task-panel.tsx`, `scripts/a11y.mjs`, and the feedback backlog doc. The `src/lib/*` files were not individually globbed because of a glob-syntax failure; the git status lists them as existing and modified.
- Possibly missing: `sse.mjs` (subscription and emit, see must-fix 3). `chat-page.tsx` is needed for the Alt+Arrow listener and for the agents data wiring in the chat page, but is not in the list ("on the chat page"). `src/ui/server.mjs` may be needed if routes are registered there. Keyboard-shortcuts help file (if any).
- `live-review.mjs` is listed for an export that does not match the code (see must-fix 1).
