# Accessibility

Shipline's browser UI is built to WCAG 2.1 level AA. The automated part is checked on every change; the manual part is a
checklist you run before a release.

## What is supported

- **Keyboard only.** Everything is reachable and operable without a mouse, in a logical order, with no traps. Dialogs,
  sheets and menus trap focus while open (the page behind is `inert`) and return it to what opened them. A **Skip to chat**
  button is the first Tab stop.
- **Focus ring.** Every focus gets a 2px ring in the palette's `--ring` colour, which is at least 3:1 against the surfaces
  in all five palettes, light and dark.
- **Landmarks.** The sidebar (or phone tab bar) is the `Main` navigation, the page is `main`, and the review panel is a
  `complementary` region named "Review panel".
- **Names and labels.** Every icon button has an accessible name. Form fields have labels, one line of help text and an
  inline error that is linked to the field (`aria-describedby`, `aria-invalid`) and announced.
- **Live regions.** A finished reply, the working line (at most one change every 5 seconds), a prompt waiting
  ("Claude needs your answer"), the review panel opening by itself ("Plan ready to review") and toasts are announced
  politely. A streamed reply is not read word by word.
- **Patterns.** Tabs, radio groups (the permission and question rows), menus, dialogs, the resize splitter and
  collapsibles (`aria-expanded`) follow the ARIA Authoring Practices.
- **Colour.** Text is at least 4.5:1 (3:1 for large text and interface parts) in all five palettes, light and dark. Status
  chips carry their text, not only a colour.
- **Motion.** With `prefers-reduced-motion` the shimmer, the panel and sheet animations, transitions and smooth scrolling
  are off.
- **Size and zoom.** The layout reflows down to 320 px and at 200% zoom; icon buttons are at least 24 by 24 px.

Rendered Markdown and a task's `wireframes.html` are third-party content: they are shown as written (the wireframes in a
sandboxed frame) and are not rewritten.

## The automated check: `pnpm a11y`

```bash
pnpm a11y                  # build the UI, then check everything
pnpm a11y --no-build       # use packages/cli/ui-dist as it is
pnpm a11y --only "panel"   # only the scenarios and states whose name contains the text
pnpm a11y --no-phone       # skip the 390x844 pass
pnpm a11y --reflow         # also warn about pages that scroll sideways at 320 px
```

It builds the UI, starts the UI server (through `packages/cli/scripts/dev-cli.mjs`, the dev-only entry) on a scratch `SHIPLINE_HOME` with a fixture repo (`scripts/a11y-fixture`, Shipline
committed on `main`) and the fake `claude` the tests use, and opens each page and state in headless Chromium. On each it
runs axe-core with the `wcag2a`, `wcag2aa`, `wcag21a` and `wcag21aa` tags, in light and dark, with the mocha palette and
graphite, with reduced motion on. Any violation fails the run, printed with its rule, the element and the page; a
summary lists the violations by page.

What it covers (the phone layout, at 390 by 844, where one exists):

| State | How it is reached |
| --- | --- |
| New chat, the ticket picker ok, empty, missing, needs sign-in and failed | the fake `claude` in probe and fetch modes |
| Chat with activity groups, the minimap, the composer, the top bar and the … menu | `normal-turn` |
| The working line | `busy-turn` |
| Permission prompt (also with the deny message open) | `permission-turn` |
| Question prompts (single, multi-select, Other) | `relay-ask`, `a11y-question-multi` |
| Plan approval: the panel opening on `plan.md`, the approval bar | `a11y-plan-approval` and a seeded task folder |
| The panel: file and diff view, image view, the changes list, split diff, full width, the Documents list, `verification.md`, `wireframes.html`, the resize handle, the compact card | clicks on that task |
| Commit approval: the diff in the panel | `a11y-commit-approval` and uncommitted changes |
| A chat in a worktree: the sidebar, the New chat note, the End chat dialog, Setup > Maintenance | a second chat while the first runs |
| All projects, Usage (with a fixture session: the explorer by task and by tool with filter chips, the trend chart and its text table, the session page with a transcript section and a subagent block open, the Live review list with items, the Live review page empty and with a stored conversation), Setup (hub, guardrails, agents and skills, phone access, maintenance, commands with a validation error and the save bar) | direct addresses |
| The install screen | a folder without Shipline, handed to the server |
| The pairing page and the "not paired" screens | their addresses, with the server's answers faked |

Chromium is found through `PLAYWRIGHT_CHROMIUM_PATH` or the playwright cache. If there is none, the script says how to get
one: `npx playwright install chromium`. CI runs `pnpm a11y` on the full Linux job. `playwright-core` and `axe-core` are
root devDependencies and never part of the app. The check runs on macOS and Linux.

axe finds about a third of the problems a person would. The checklist below covers the rest.

## The manual pass (before a release)

Run the same flow twice, once with the keyboard alone and once with a screen reader (VoiceOver on macOS: Cmd+F5), in the
mocha palette:

1. **New chat.** Tab from the page's start: the first stop is **Skip to chat**. Reach the message box, type a request,
   send it.
2. **Answer a question.** When "Claude needs your answer" is announced, the choice rows are a radio group: arrow keys move,
   Enter or a number chooses. A multi-select question has checkboxes and **Submit**; typing in **Other** selects it.
3. **Approve a plan in the panel.** "Plan ready to review" is announced, the panel is open on `plan.md`, and focus has not
   moved. Tab into the panel, read the plan, reach **Approve** and **Not yet** in the bar at its foot. **Esc** collapses
   the panel; the drag handle moves with the arrow keys.
4. **Review a diff.** Open Changes: `j` and `k` (and the Next and Previous buttons) step through the files; switch
   Unified and Split; select text and use **Ask Claude about this**.
5. **End the chat.** Open the … menu, choose **End chat**, answer the dialog (and "Also remove its worktree?" for a worktree
   chat). Focus returns to the … button.

Then check:

- 200% zoom and a 320 px wide window: nothing is cut off or needs sideways scrolling (code blocks and diffs scroll inside
  their own box).
- Reduced motion (System Settings, Accessibility, Display): no shimmer, no sliding panel.
- Contrast spot checks in two palettes, light and dark.
- VoiceOver: a reply finishing, a prompt waiting and the plan being ready are announced once each; the status chips read
  as text ("Ended", "worktree").

### Results

| Date | Who | Keyboard only | Screen reader | Zoom, reflow, motion | Notes |
| --- | --- | --- | --- | --- | --- |
| _not yet run for 3.0.0_ | | | | | The automated check (`pnpm a11y`) passes; the manual pass needs a person at the keyboard and VoiceOver, and is recorded here when it is done. |
