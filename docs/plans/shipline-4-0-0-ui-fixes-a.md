# Shipline 4.0.0, plan A: the Live review bug, the toast, the composer height and the chat scrollbar

**Status:** Approved (2026-12-15)
**Release:** inside 4.0.0 (unreleased; branch `release/4-0-0`, uncommitted).
**Source:** backlog `docs/plans/shipline-4-0-0-desktop-ui-feedback.md`, items 5, 1, 2 and 7. Plans B, C and D cover the
other items and follow this one. Item 6 stays a later idea.
**Builds on:** `docs/plans/shipline-4-0-0-desktop-app.md` and `docs/plans/shipline-4-0-0-desktop-production.md`.

## Problem & Goal

First real use of the 4.0.0 app turned up four problems that make it feel broken:

1. **Live review and Usage don't see projects opened in the app** (item 5). Live review shows "This task or chat no
   longer exists." for any chat in an app-opened repo.
2. **"Always allow in this repo" prints the whole rule in the toast** (item 1). A compound Bash command fills ten
   lines, in the body font, broken mid-word. There is also no screen to see or undo the saved rules.
3. **A long prompt breaks the composer** (item 2). The input grows without a limit on desktop and pushes the
   conversation and the button row around.
4. **The chat scrollbar sits in the middle of the window** (item 7). The conversation's scroll box ends where the
   floating Changes card's reserved space begins.

Goal: all four fixed, each with a test or an a11y/smoke check that would have caught it.

## Scope

### In

1. **Live review and Usage include app-opened (machine) projects.**
2. **Toast:**
   - one line, code font, the rule cut to about 60 characters, and a **View** action;
   - every toast capped at 3 lines.
3. **"Allowed commands" section on the repo's Setup page:**
   - shows every rule in `permissions.allow` of the repo's `.claude/settings.local.json`, in full, in a code font;
   - **Remove** per rule;
   - the toast's View jumps here.
4. **Composer:** grows line by line up to **40% of the window height**, then scrolls inside. The button row stays fixed.
   Long unbroken text wraps.
5. **Chat scrollbar:** the conversation's scroll box spans the full width to the window edge. The floating compact
   Changes card sits over it, and the conversation **content** keeps clear of the card. The scrollbar is at the
   window's right edge, the full height of the transcript area.

### Out

- **Item 6** (a warning when Claude works in another repo): a later idea.
- **Items 3, 4 and 8–11:** plans B, C and D.
- Editing rules (only Remove), and adding rules by hand.
- Rules in `.claude/settings.json`, in user-level settings, or in the machine `settings.json`. The list shows only the
  repo's `settings.local.json` allow list, which is the one file "Always allow in this repo" writes.
- The phone layout of the composer (it already uses `field-sizing-fixed`), apart from keeping it working.

## Surface Area

### 1. Live review and Usage see machine projects (CLI server)

- **`packages/cli/src/ui/usage/index.mjs` `listRepos()`:**
  - Today it builds its map from `readRegistry().projects` only.
  - It also adds every entry of `readMachineRepos()` (from `../../store.mjs` / `machine.mjs`, the function
    `projects.mjs` already uses) whose id is not already in the map.
  - Same shape as the registry entries: `{ repoId: id, name, root, paths: [realOf(root)], tasks }`, where `name` is the
    group name or the folder name, as today. Machine entries have no `worktreeOf`.
- **`packages/cli/src/ui/live-review.mjs` `list()`:** the second read, `const { projects } = readRegistry()` (about line
  662), is used for per-project data in the list. It takes the same union: registry projects plus machine repos not
  already present, each with the fields the code reads (`id`, `root`, `group`). Put the union in one small exported
  helper in `usage/index.mjs`, `knownProjects()`, returning `[{ id, root, group?, worktreeOf? }]`. Both `listRepos()`
  and `live-review.mjs` use it, so the two lists can't drift again.
- **Nothing changes for CLI users:** the machine list is empty there, since `readMachineRepos()` reads under
  `SHIPLINE_HOME`.

### 2. Toast (UI)

- **`packages/ui/src/pages/chat/permission-card.tsx`** (line 66, `toast.success(\`Always allowed in this repo: ${prompt.rule}\`)`):
  - It calls a new helper, `ruleToast(rule, repoId)`, in a new file `packages/ui/src/lib/rule-toast.tsx`. The helper
    renders "Always allowed in this repo:" followed by the rule in `<code>`.
  - The rule is cut at 60 characters with "…". The full rule goes in the `title` attribute, for hover.
  - The toast has an action, **View**, that navigates to `setupSubHash(repoId, 'allowed')`
    (`#/setup/<repoId>/allowed`).
- **All toasts:** the `<Toaster>` in `packages/ui/src/main.tsx` clamps a toast's description to 3 lines (`line-clamp-3`), and lets
  long tokens break (`break-words`), so no other long toast can grow past three lines.

### 3. Allowed commands (CLI server + UI)

**Server, in `packages/cli/src/ui/local-settings.mjs`.** It stays the one writer of `.claude/settings.local.json`:

- `readAllowRules(root)` returns `string[]`: `permissions.allow` when the file exists and parses, `[]` when the file is
  missing. A file that doesn't parse throws HttpError 409 `local-settings-invalid`, reusing the existing message style.
- `removeAllowRule(root, rule)` removes exactly that string from `permissions.allow`. Every other key and order is kept
  and the file is written back as 2-space JSON, as `appendAllowRule` does. An empty `allow` array is left as `[]`; the
  file is never deleted. It returns `{ removed: boolean }`.

**Routes, repo-scoped, next to the setup routes in `packages/cli/src/ui/setup.mjs`'s `routes()`:**

- `GET /api/setup/allowed` returns `{ rules: string[], file: '.claude/settings.local.json' }`.
- `DELETE /api/setup/allowed` with body `{ rule }` returns `{ removed, rules }`. An unknown rule gives `removed: false`
  (not an error).

**Allowed for every repo kind,** CLI-managed ones included: `settings.local.json` is git-ignored and is not part of the
committed setup that "Managed by the Shipline CLI" protects. In a machine repo with the terminal toggle on, the file also
holds hooks. Only `permissions.allow` is read or changed.

**UI (`packages/ui/src/pages/setup/allowed-commands.tsx`, new):**

- A new Setup sub-page, `#/setup/<repoId>/allowed` (a new `SetupSub` value `'allowed'`).
- It is listed on the Setup hub like the other sub-pages (guardrails, agents, phone, config, maintenance).
- It is shown for every repo kind, CLI-managed included.

- **Title:** "Allowed commands".
- **Description:** "Commands you chose 'Always allow in this repo' for. Saved in `.claude/settings.local.json` (not
  committed)."
- **List:** each rule in a code font, wrapping (never truncated here), with a Remove button.
- **Remove** asks first ("Remove this rule? Claude will ask again next time."), then calls DELETE and refreshes the list.
- **Empty:** "No commands are always allowed in this repo yet."
- **Error** (`local-settings-invalid`): the server's message plus "Open the file in your editor", using the existing
  open-in-editor action if the Setup page has one; otherwise just the message.

### 4. Composer height (UI)

- **`packages/ui/src/pages/chat/composer.tsx`:** the desktop `<Textarea>` (not mobile) gets `max-h-[40vh]
  overflow-y-auto break-words`. It keeps `field-sizing-content`, so it grows line by line up to the cap, then scrolls
  inside.
- **The composer's outer container:** the button row (`+`, mode, model, context %, send) stays visible and doesn't
  move. The textarea is the only flexible part.
- **Line wrapping:** long tokens (pasted paths, minified code) wrap instead of widening the box (`[overflow-wrap:anywhere]`
  on the textarea).
- **Reproduce first:** paste roughly 200 lines, plus one 2,000-character line with no spaces. Record what breaks before
  the change, and check it again after.

### 5. Chat scrollbar (UI)

- **`packages/ui/src/pages/chat/chat-page.tsx`** (the `inline && 'pr-[340px]'` branch, about line 1052): the 340 px
  right padding moves **off** the column that contains the scroll box. In inline mode the floating compact card
  (`absolute top-3 right-3 w-[360px]`) is laid over the transcript.
- **`packages/ui/src/pages/chat/message-list.tsx`:** the scroll box spans the full width. Its inner content wrapper
  (`mx-auto max-w-[760px]`) gets a right margin or padding in inline mode, so no text sits under the card. The list
  takes a new prop, `reserveRight?: number` (340 when the card is inline, else 0). The padding applies to the content
  inside the scroll box, so the scrollbar stays at the box's right edge, which is now the window edge.
- **The minimap** (`minimap.tsx`, positioned `left-3` in the same relative wrapper) is not affected. Plan B reworks it.
- **Other panel modes** stay as they are: the overlay (narrow window) and expanded (side-by-side `aside`) modes. In
  expanded mode the scroll box already ends at the panel's border.
- **Edge:** the composer, decision dock and banners above the transcript keep their own centering. Only the transcript
  scroll box changes.

## Files to Touch

**CLI (`packages/cli`)**

- `src/ui/usage/index.mjs` — modify: a `knownProjects()` helper (registry plus machine repos, de-duplicated by id);
  `listRepos()` uses it.
- `src/ui/live-review.mjs` — modify: `list()` uses `knownProjects()` instead of `readRegistry()`.
- `src/ui/local-settings.mjs` — modify: `readAllowRules`, `removeAllowRule`.
- `src/ui/setup.mjs` — modify: the `GET` / `DELETE /api/setup/allowed` routes.
- `test/ui/live-review.test.mjs` — modify: a machine-opened project (a repo in `machine/repos.json` and not in the
  registry). GET `/api/live-review` for its chat answers 200, and it appears in `/api/live-review/list`.
- `test/ui/usage-routes.test.mjs` — modify: the same project appears in the Usage per-project data.
- `test/ui/local-settings.test.mjs` — modify:
  - read: missing file → `[]`; invalid JSON → 409;
  - remove: an existing rule; an unknown rule → `removed: false`; other keys and hooks kept; the file is never deleted.
- `test/ui/setup.test.mjs` — modify: the allowed routes, end to end.

**UI (`packages/ui`)**

- `src/lib/rule-toast.tsx` — create: `ruleToast(rule, repoId)`, with the truncation, code font and View action.
- `src/pages/chat/permission-card.tsx` — modify: use `ruleToast`.
- `src/main.tsx` — modify: the `<Toaster>` `toastOptions`, so every toast's description is `line-clamp-3` and
  `break-words`.
- `src/pages/setup/allowed-commands.tsx` — create: the Allowed commands sub-page.
- `src/pages/setup/setup-hub.tsx` — modify: an "Allowed commands" entry linking to the sub-page, with the rule count.
- `src/pages/setup/setup-page.tsx` — modify: render the `allowed` sub-page.
- `src/lib/api.ts`, `src/lib/queries.ts`, `src/lib/types.ts` — modify: `allowedRules`, `removeAllowedRule`,
  `AllowedRules`.
- `src/lib/routes.ts` — modify: `'allowed'` added to `SetupSub` and to the hash parser.
- `src/pages/chat/composer.tsx` — modify: the textarea cap, scroll and wrap.
- `src/pages/chat/chat-page.tsx` — modify: drop `pr-[340px]` from the column; pass `reserveRight` to the message list.
- `src/pages/chat/message-list.tsx` — modify: the `reserveRight` padding on the content wrapper.

**Checks**

- `scripts/a11y.mjs` — modify, adding these states:
  - the Allowed commands sub-page with three rules, one very long, plus the empty state;
  - a chat with a long draft in the composer (desktop);
  - the inline Changes card over a long transcript.
- `packages/desktop/scripts/smoke.mjs` — modify: after the approval card shows, open Live review for that chat
  (`GET /api/live-review` with the chat target) and expect 200, not 404.

**Docs**

- `docs/plans/shipline-4-0-0-desktop-ui-feedback.md` — modify: mark items 1, 2, 5 and 7 as "planned in
  shipline-4-0-0-ui-fixes-a.md".

## Behavior & Edge Cases

- **Live review list:** a project in both the registry and `repos.json` appears once. The registry entry wins, since it
  has the worktree data.
- **A machine repo whose folder is gone:** treat it like a registry project whose folder is gone, the existing behaviour
  (it is skipped, or shows "Folder not found", wherever the list already handles that).
- **Toast for a short rule** (≤ 60 characters): shown whole, no "…".
- **Toast View while the toast is open from another repo's chat:** View goes to the repo of the chat the rule was
  saved for (`repoId` captured at save time).
- **Remove while a chat runs:** the change takes effect for new permission checks. A chat that already allowed the
  rule "for this chat" keeps that until it ends; this is Claude Code's behaviour, so no special handling.
- **settings.local.json edited by hand meanwhile:** the list re-reads on open and after each Remove.
- **Composer:**
  - The 40% cap follows the window when it is resized.
  - The slash-command menu and the mention menus still open above the composer.
  - The shell-mode (`!`) font is unchanged.
- **Scrollbar:**
  - Narrow window (overlay mode): unchanged.
  - Card closed: no reserved padding.
  - Content shorter than the screen: no scrollbar, as today.
  - The minimap stays clickable, as today.

## Constraints

- `local-settings.mjs` stays the only writer of `settings.local.json`.
- No new dependencies.
- The browser UI (`shipline ui`) gets the same fixes; nothing here is desktop-only.
- WCAG 2.1 AA, as the rest of the UI:
  - the Remove buttons are labelled with the rule ("Remove rule Bash(git status:*)");
  - the toast's View is a real button;
  - the composer's scroll area stays reachable by keyboard.

## Verification

- **CLI:** the tests in Files to Touch, plus the full `pnpm test:cli`.
- **UI:** typecheck, build, `pnpm format:check`, and `pnpm a11y` with the new states, 0 violations.
- **Packaged app:** `pnpm desktop:dist`, then `pnpm desktop:smoke` with the new Live review step.
- **Manual, in the installed app:**
  1. Open Live review from a chat in an app-opened repo: it loads. Usage lists that repo.
  2. "Always allow in this repo" on a long compound command: a one-line toast with View. View opens Setup → Allowed
     commands, with the rule in full. Remove it: confirm, then it's gone from `.claude/settings.local.json`, and any
     hooks in the file are untouched.
  3. Paste a 200-line prompt: the composer stops at about 40% of the window and scrolls inside. The buttons stay put.
     A 2,000-character unbroken line wraps.
  4. With the compact Changes card open beside a long chat: the scrollbar is at the window's right edge, and no text
     sits under the card.

## Open Questions

- None.
