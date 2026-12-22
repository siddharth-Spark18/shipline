# 4.1.0: any file Claude can read as an attachment, session time in the chat header, chat defaults in Settings, and copy buttons

**Status:** Approved
**Release:** 4.1.0, on branch `release/4-1-0` (built after polish plans A–D, which are built and verified).
**Stakes:** high. The plan adds uploads and a file-serving route, an IPC call that opens files, and a change of every
chat's default permission mode to Auto.

## The user's request (verbatim)

> two things, we need to allow all the attachment types the claude code takes and also the running time shown in the
> header should be total time that conversation is on, basically the session time

> also i would like the chat to be on default auto mode and default model to be opus with high
> and we should have a setting for this in the settings

> also the things the user needs to copy, should have a copy button on it just like claude gives

> also where is the cost we were showing in the header

## Problem & Goal

1. **Attachments:** the composer accepts only PNG, JPEG, GIF and WebP images. Claude Code takes images, PDFs and any
   text or code file. When you drop a file into Claude Code, it puts the file's path in the message and Claude reads it.
   Shipline should take the same files.
2. **Session time:** the header's "Running 1m" chip shows only while Claude works a turn, and counts only that turn.
   The user wants the time the conversation has been going.

**Success:**
- A PDF, a CSV, a log, a `.ipynb` or a code file can be attached by button, drag-and-drop or paste. Claude reads it
  without a permission prompt and answers about its contents.
- After sending, the message shows a chip per file. Clicking a chip opens the file: in its default Mac app in the
  desktop app, or as a download on a phone.
- The header always shows one time chip, the time since the chat started. It ticks while Claude works, and stops at the
  last activity otherwise.

## Decisions (from the interview, 2026-12-22)

- **Delivery:** like Claude Code. Shipline saves a copy of each non-image file and adds its path to the message, and
  Claude reads it with its Read tool. Images keep today's path: inline image blocks.
- **Accepted types:** anything Claude can read:
  - images: PNG, JPEG, GIF and WebP;
  - PDF;
  - Jupyter notebooks (`.ipynb`);
  - any text file, judged by content, whatever its extension.

  Binary files Claude can't read (zip, video, executables, other image formats such as HEIC, BMP or TIFF) are refused
  with a message.
- **Where files live:** in Shipline's data folder, in one app-wide folder per chat id:
  `$SHIPLINE_HOME/attachments/<chatId>/` (`shiplineHome()` from `store.mjs`). That's outside the repo, so the files are
  never committed.
  - **Why app-wide and not per project store:** a chat keeps its id when it moves from No folder into a project
    (`projects.mjs` `moveChat`, which copies only the session file). Worktree chats share the id too. So the paths
    already in the message text stay valid. The folder is given to Claude with `--add-dir`, the way Live review already does
  (`claude.mjs:261`, `live-review.mjs:185-215`).
- **Limits:**
  - each file can be up to 20 MB;
  - a message can carry up to 10 files plus up to 5 images;
  - images keep their 5 MB limit.
- **Chat deleted:** its attached files are deleted with it.
- **In the chat:** a chip with an icon, the name and the size. Clicking it opens the file (desktop) or downloads it
  (phone).
- **Header:**
  - one chip, always shown;
  - it holds the time since the chat started;
  - while Claude works it has a small spinner, and its tooltip reads "Working";
  - the per-turn "Running" time goes away.
- **Old or ended chats:** the time runs from the chat's start to its last activity (`last_active`). It ticks only while
  a turn is running.

## Scope

**In:**
- non-image file attachments in project chats and chats without a folder, from both the laptop and a paired phone;
- the upload route;
- moving files into the chat's folder on send;
- `--add-dir`;
- chips in the message, live and in rebuilt chats;
- opening or downloading a file;
- deleting a chat's files with the chat;
- cleanup of uploads that were never sent;
- the session-time chip.

**Out:**
- attaching folders;
- previews of file contents in Shipline;
- editing an attachment;
- images over 5 MB sent as files;
- attachments in Live review's input;
- the summed working time (`activeMs`), which stays where it is used today.

## How it works

### 1. Upload (server)

- **New route** `POST /api/attachments?name=<file name>`, in `chat-routes.mjs`. It's available in every chat context,
  repo and folderless (`chat-<id>`).
  - **Request:** the raw bytes, with `Content-Type: application/octet-stream`. `maxBody` is 20 MB.
  - **Raw bodies:** this route needs `server.mjs` to support a route option `raw: true`. With that option the body is
    passed as a Buffer and is not JSON-parsed.
- **Classification**, in a new `cli/src/ui/attachments.mjs`, function `classify(name, buf)`:
  - **PDF:** the bytes start with `%PDF-`.
  - **Notebook:** the name ends with `.ipynb` and the content is valid UTF-8 JSON.
  - **Text:**
    - the first 8 KB has no NUL byte;
    - the whole file decodes as UTF-8 (fatal `TextDecoder`), or is ASCII-compatible text in another single-byte
      encoding (a valid-UTF-8 check on the first 8 KB is enough to accept).
  - **Images:** they go through the existing image path, not this route. If an image type is uploaded here, the answer
    is 400 `use-image`. The UI never does that.
  - **Anything else:** 415 `unreadable-file`, "Claude can't read this kind of file".
  - **Empty file:** 400 `empty-file`.
- **Storage:** `$SHIPLINE_HOME/attachments/pending/<uploadId>/<safe name>`.
  - **`uploadId`:** 16 random hex characters.
  - **Safe name:** the base name only, with `/`, `\`, NUL and control characters replaced by `_`, cut to 120
    characters while keeping the extension. It can't be empty, `.` or `..`; those become `file`.
- **Answer:** `{ id, name, size, kind: 'pdf' | 'notebook' | 'text' }`.
- **Clean-up:** pending uploads older than 24 hours are removed when the server starts, and whenever a new upload is
  made. This is best-effort and errors are logged.

### 2. Send (server)

- **The send bodies gain `files: string[]`** (upload ids, 10 at most), next to `images`:
  - `POST /api/chats` (start);
  - the send route;
  - the queue route (`setQueue`).
- **Parsing:** `parseFiles` checks each id exists under `pending/` in this context. A bad or unknown id gets 400
  `bad-file`.
- **A message may be only files:** with no text and no images, it's accepted.
- **On send,** inside `chat.mjs` `writeUser` (see R1-4 in the amendments), the server:
  1. moves each upload to `$SHIPLINE_HOME/attachments/<chatId>/<uploadId>/<safe name>` (rename, falling back to
     copy and remove);
  2. adds this block to the end of the message text, after a blank line:

     ```
     Attached files (read each one with the Read tool):
     - /abs/path/report.pdf (1.2 MB)
     - /abs/path/data.csv (48 KB)
     ```

     The exact header line is a constant (`ATTACHED_HEADER` in `attachments.mjs`). The UI looks for the same text. The
     size uses the UI's existing byte format (KB/MB, one decimal for MB).

  A queued message's files are moved when it is actually sent (R1-9 in the amendments).
- **`--add-dir`:** every spawn of a chat's claude (start and continue) creates
  `$SHIPLINE_HOME/attachments/<chatId>/` if it's missing and passes `--add-dir` for it. That's in the chat argv
  builder in `claude.mjs` (around line 171) and its callers in `chat.mjs`. The folder exists before the first upload,
  so a chat that is already running can read files added later.
- **Folderless chats** use the same app-wide folder. "Make this a project" needs no special case: the chat keeps its id,
  so its files and the paths in its messages stay where they are.

### 3. Open and download

- **Route:** `GET /api/chats/:id/attachments/:uploadId/:name` serves the file.
  - **Response:** `Content-Disposition: attachment` and the right content type (`application/pdf`, `text/plain;
    charset=utf-8`, `application/json` for notebooks).
  - **Path checks:** the path is resolved with `realpath` and must stay inside `$SHIPLINE_HOME/attachments/<id>/`.
    The `:id` must also be a chat of this context.
    Otherwise 404.
- **Desktop:** a new IPC call, `desktop:open-attachment`, in `main.mjs`, `preload.cjs` and `lib/desktop.ts`.
  - **Checks**, the same as plan D's Reveal in Finder handler: the call must come from the app (`senderIsApp`), and the
    path must be an absolute string that exists.
  - **Extra check:** the realpath must be inside `<the app's SHIPLINE_HOME>/attachments/`, the same home `main.mjs` gives
    the server.
  - **Then:** `shell.openPath`, returning `true`, or `false` with the toast "That file is no longer there."
- **Phone:** the chip is a link to the GET route.

### 4. Delete

Plan A's chat delete (`DELETE /api/chats/:id` and the folderless delete) also removes
`$SHIPLINE_HOME/attachments/<chatId>/` with `rmSync(…, { recursive: true, force: true })`. A folderless chat that was
moved into a project no longer has a folderless entry, so it can't be deleted twice.

### 5. UI: composer

- **Accepted files:** `attachments.tsx`. The file input's `accept` attribute is removed, so any file can be picked.
  Drop and paste take any file.
  - **Images** (the four types) follow today's path: data URL, 5 MB, at most 5.
  - **Every other file** uploads at once to `POST /api/attachments`.
- **The chip in the composer:**
  - **While uploading:** a spinner.
  - **When done:** an icon by kind (PDF, notebook, text) with the name and size, and an × to remove it. Removing a
    pending upload only drops it from the draft; clean-up removes the file later.
- **Errors:**
  - "<name>: Claude can't read this kind of file";
  - "<name>: larger than 20 MB";
  - "<name>: up to 10 files per message";
  - a failed upload shows the chip in red with a Retry.
- **Send** is disabled while any upload is in flight. The send call passes `files: [ids]`.
- **The draft** keeps attached uploads when the user switches chats only if today's `sharedDraft` keeps images. Files
  follow images.

### 6. UI: message

`message-list.tsx` (user message):
- **Parsing:** if the text ends with the `ATTACHED_HEADER` block, the block is cut from the shown text and parsed into
  `{ path, name, size }` chips. The name is the last path segment, and the upload id is the segment before it.
- **The block's text is not shown.**
- **On rebuild:** this works for rebuilt chats too, because the block is part of the text saved in Claude's session
  file.
- **Click:**
  - **desktop:** `desktop.openAttachment(path)`;
  - **elsewhere** (a phone, or the CLI's browser UI): a link to the GET route, built from the chat id, the upload id and
    the name.

### 7. Session-time chip (header)

`chat-top-bar.tsx` replaces `RunningChip` with `SessionTimeChip`.
- **Start:** `chat.created`.
- **End:** while `busy`, the current time, ticking every second for the first minute and then every 15 seconds.
  Otherwise `chat.last_active`.
- **Text:** `formatDuration(end - start)` (`lib/format.ts`), for example "2h 14m".
- **When busy:** a small spinner before the text, and the tooltip "Working · session time". When idle, the tooltip is
  "Session time".
- **Shown:** always, for every chat that has a `created`, including ended chats. A brand-new chat before its first
  answer shows "0s".
- **Phone header:** the same chip.
- **Number format:** `tabular-nums` on the text so it doesn't jitter.
- **Data:** `created` and `last_active` already come with the chat from `GET /api/chats/<id>` (`types.ts:846-847`).
  The live `last_active` updates through the existing `chats` SSE when a turn ends (`chat.mjs:379`). No server change.

### 7b. Session cost chip (header), decided 2026-12-22

Polish plan C's one-row header dropped the second row, so the desktop header lost the session's cost and tokens. They
come back as a chip.

- **Where:** `SessionCostChip` sits next to `SessionTimeChip` in `chat-top-bar.tsx`, in the same style.
- **Text:** the chat's cost, as "$1.24", using `fmtCost`.
- **Data:** the same `useChatUsage(repoId, chatId, busy)` that `session-details.tsx:76` uses.
- **Tooltip:** tokens in and out, with cache reads and writes, the same numbers and wording `SessionDetails` shows.
  It ends with "API-equivalent cost of every request in this chat, subagents included".
- **Click:** opens the Usage page for this session, the same link `SessionDetails` already has.
- **When shown:** only once the usage index knows the session (the same rule as `SessionDetails`). Until then it's
  absent, not "$0.00".
- **Phone:** unchanged; the details sheet already shows cost.
- **Files:** `chat-top-bar.tsx` (already listed). `chat-page.tsx` passes `repoId` and `chatId` if the top bar doesn't
  have them. The chip reuses `useChatUsage` and the formatters from `session-details.tsx`, exported if they aren't
  already.

### 8. Chat defaults in Settings (Auto, Opus, High)

**Decisions (2026-12-22):**
- **The defaults:** every new chat starts with model **Opus** (`opus` alias), effort **High** and mode **Auto**.
- **A setting:** these are set in Settings.
- **One default, not per-project memory:** new chats always start with the Settings values. Changing a control inside a
  chat changes only that chat, and projects stop remembering the last pick.
- **Chats without a folder** use the same defaults, Auto mode included. That replaces the 4.1.0 review-fixes rule that
  forced Manual on them (`chat.mjs:798`).
- **A model that doesn't support Auto:** the chat starts in Manual and shows one line: "<Model> doesn't support Auto, so
  this chat asks before using tools."

**Server:**
- **Storage:** `preferences.mjs` adds `chatDefaults: { model, effort, permissionMode }` to `ui-preferences.json`.
  - **Defaults** (when missing or invalid): `{ model: 'opus', effort: 'high', permissionMode: 'auto' }`.
  - **Values:**
    - `model` is one of `FALLBACK_MODELS` (`default`, `opus`, `sonnet`, `haiku`);
    - `effort` is one of `EFFORT_LEVELS`;
    - `permissionMode` is one of `PERMISSION_MODES`.
  - **Routes:** sent in `GET /api/preferences` and set through `POST /api/preferences`, which is laptop-only like the
    other preferences.
  - **SSE:** the existing `preferences` event.
- **New chat start** (`chat.mjs` ~788):
  - **For a new chat,** `chat.picked = readChatDefaults()` from preferences, not `pickKeys(readDefaults(root))`.
  - **The Manual override is removed** for `projectMode === 'scratch'`.
  - **When Auto is picked:** if the known model list (`readDefaults(root).models`, cached from earlier inits) has the
    picked model with `supportsAutoMode === false`, the server starts in `manual` and sets a `defaultsNote` on the
    chat. The note is sent with the controls, and the UI shows it as a muted line above the composer until the user
    changes mode.
  - **When the list is empty** (first chat ever), Auto is passed. The mode Claude reports back is shown as it is today.
- **A continued chat** keeps its own saved controls, as today.
- **`setControls`** (`chat.mjs` ~972) no longer calls `writeDefaults(root, patch)`:
  - a change applies to that chat only;
  - `writeDefaults(root, { models })` at init stays, so the model list is still cached;
  - with no chat (the New chat screen's pickers), the change goes to the draft of the next chat only. The New chat
    screen holds the picks in its state and sends them with the first message, in `controls` on `POST /api/chats`. The
    server validates them with `validateControls`.
- **`getControls`** with no chat returns the Settings defaults instead of the repo's remembered picks.
- **`POST /api/chat/controls`** drops the 400 "Chats without a folder always ask before using a tool." Folderless chats
  can change mode like any other.

**Settings UI** (`settings-page.tsx`, General section, using plan D's `SettingsGroup` and `Segmented`): a new group,
"New chats".
- **Model:**
  - a select of Default, Opus, Sonnet and Haiku;
  - the description reads "The model every new chat starts with".
- **Effort:**
  - Segmented, with Low, Medium, High, Extra high and Max;
  - the description reads "How hard Claude thinks; higher is slower and uses more of your plan".
- **Mode:**
  - a select of Manual, Accept edits, Plan and Auto, with the same labels as the chat's mode picker;
  - the description reads "Auto lets Claude decide which tools are safe to run without asking".
- **Saving:** a change saves at once, like the other General preferences.
- **Phones:** hidden on a paired phone, like the rest of Settings.

**Note for the phone:** the New chat screen on the phone uses the same defaults, from the preferences it already loads.

### 9. Copy buttons (decided 2026-12-22: code blocks and each reply)

- **Code blocks:** every fenced code block in a chat message gets a **Copy** button. It sits top-right, next to the
  existing **Wrap** button, in the same style and size (`components/markdown.tsx` `CodeBlock`).
  - **Desktop:** the desktop `pre` renderer (`WIDE_COMPONENTS.pre`) is replaced by the same `CodeBlock` wrapper, so both
    get Wrap and Copy. On desktop both buttons show on hover or keyboard focus of the block. They're always shown on
    touch screens.
  - **What's copied:** the block's code text exactly, from the `code` child's text content, without the language label
    and without a trailing newline added.
- **Claude replies:** under each finished Claude reply (a run of `text` items in `message-list.tsx`, not while
  streaming), a small Copy icon button (`IconButton`, label "Copy reply"). It sits in the same row as "Worked for 16s"
  where that row exists, or alone under the reply. It copies the reply's Markdown source: the text items' `text`, joined
  by a blank line.
- **Feedback:** after a copy, the button shows a check icon and "Copied" for 1.5 s. No toast.
- **Failure:** if the clipboard write fails, the toast "Couldn't copy" appears.
- **Accessibility:**
  - the buttons are real `<button>` elements with labels ("Copy code", "Copy reply");
  - the "Copied" state is announced through `aria-live="polite"`.
- **Not included:** inline code, user messages, tool output and diffs. Those already have their own views, or are out
  of scope.

## Alternatives considered

- **Send non-image files inside the message** (PDF `document` blocks, text inlined): rejected by the user. Size limits,
  and fewer types work. Passing a path matches what Claude Code does with a dropped file.
- **Save attachments inside the project, gitignored:** rejected by the user. It puts files in the checkout, and
  chats without a folder would need another path.
- **Per-project-store attachments folder:** rejected. A no-folder chat that becomes a project keeps its id but not its
  store (`projects.mjs:771` `moveChat` copies only the session file), so paths already in messages would go stale.
- **One JSON send body with the files base64-encoded:** rejected. 10 × 20 MB is about 270 MB of JSON, far over the
  40 MB body limit (`http.mjs:5`), so there's a separate raw upload route.
- **Session time as summed working time** (`activeMs`): rejected by the user, who wants time since the chat started.
- **Settings default only for projects without a remembered pick:** rejected by the user, who wants the Settings default
  every time.

## Assumptions (to check)

- **Checked 2026-12-22:** headless `claude -p --input-format stream-json` (2.1.354) accepts and reads `document`
  blocks with a base64 PDF and with `source.type: 'text'`.
- `claude` accepts `--add-dir` for chats as it does for Live review (`claude.mjs:261`), and reading a file inside an
  add-dir needs no permission prompt in any mode.
- Claude Code's Read tool reads PDFs, `.ipynb` and text files from a path given in the message.
- The `opus` alias resolves for the user's account, and `high` is a valid effort for it.
- Claude Code's `auto` permission mode is available to the signed-in account. The `supportsAutoMode` model field
  (`controls.mjs:53`) is the signal.
- `chat.created` and `chat.last_active` are on the chat object the chat page already has (`types.ts:846-847`).
  `last_active` is updated when each turn ends (`chat.mjs:379`).
- The server's route table allows a route-level option (like `maxBody`) that can make a raw-body route.

## Rollout and rollback

- Ships in 4.1.0 with the rest of the branch; no flag.
- **Rollback:** revert the commit.
  - Files under `$SHIPLINE_HOME/attachments/` are left behind harmlessly.
  - The `chatDefaults` key in `ui-preferences.json` is ignored by older versions.
  - The message text keeps the "Attached files" block as plain text.
- **Existing data:**
  - Existing chats keep their saved controls. Chats with no saved picks resume with the Settings defaults, Auto
    included (the user's decision).
  - The projects' `controls.json` keeps its model list, but its picks are no longer read for new chats.

## Review amendments (round 1, binding; these override earlier text where they differ)

- **No-folder chats get files inside the message (R1-1; decided by the user on 2026-12-22):**
  - **Why:** chats without a folder deny `Read` (`scratch-chats.mjs:40-50`, written as `permissions.deny`), and a deny
    rule can't make an exception for one folder.
  - **The deny list and the folderless system prompt stay unchanged.** Only the prompt's "files the user attaches"
    sentence is updated to say attached files arrive inside the message.
  - **In a folderless context, on send:**
    - **PDF:** a `document` content block, `{ type: 'document', title: <name>, source: { type: 'base64',
      media_type: 'application/pdf', data } }`.
    - **Notebook and text files:** a `document` block with `source: { type: 'text', media_type: 'text/plain', data:
      <the file decoded to UTF-8> }`.
    - **Order:** the blocks go after the image blocks and before the text block (`stream.mjs` `userMessage` gains a
      `documents` argument).
  - **The files are still saved** in `attachments/<chatId>/`, for the chips' open and download.
  - **The text block** ends with the same chip block, under a different constant header, `ATTACHED_INLINE_HEADER` =
    "Attached files (their contents are included above):". The UI's parser accepts both headers.
  - **Limit:** see "Inline limits for the whole chat (R2-1)" below (per file and per chat).
  - **Claude's own errors** (for example a PDF over the API's page limit) show as today's chat error.
  - **On rebuild,** `transcript.mjs` ignores `document` blocks. The chips come from the header block in the text.
  - **Project chats** keep the path and `--add-dir` approach.
- **A moved no-folder entry keeps its files (R1-2):** `deleteFolderless` (`projects.mjs:667`) removes
  `attachments/<chatId>/` only when the entry has no `movedTo`. Deleting a "moved to X" row leaves the project chat's
  files alone. There's a test.
- **The mode picker in no-folder chats (R1-3):** `chat-page.tsx:540` drops `hideMode={scratch}`. The comment in
  `chat-controls.tsx:242` is updated. The `scratch-chats.test.mjs:974` assertion for "always ask before using a tool"
  changes to the new behaviour.
- **Moving and adding the block happen in one place (R1-4):**
  - **Where:** inside `chat.mjs`, in `writeUser` (used by start, send and the queue), after every precondition has
    passed. The precondition 409s are `chat-active`, `lock-held`, `busy` and `chat-ended` (`chat.mjs:741-753`,
    `1023-1033`).
  - **What the routes pass:** upload ids (validated as pending by `parseFiles`), never paths.
  - **Consequence:** a send that fails before `writeUser` leaves the uploads pending, so a retry works.
  - **Worktree chats:** an upload recorded for a repo context is accepted by a worktree chat of that repo. The check is
    `meta.context === app.id || meta.context === <the main checkout's id>`.
  - **The block goes at the very end** of the text written to Claude, after any worktree note.
  - **The title of a files-only first message** is the first file name, for example "report.pdf". It's set in
    `chat.mjs:848` and in `setScratchTitle`.
- **The session time ends at the last turn, not at `last_active` (R1-5):**
  - **Why:** `last_active` is also written when a chat process ends (`chat.mjs:660`) and on resume (`:842`).
  - **The new field:** a `last_turn_at` field on the `sessions.json` entry. It's written when a user message is
    written (`writeUser`) and when a `result` arrives (`chat.mjs:379`). It's returned on the chat object, and its type is
    added to `ChatSummary`.
  - **The chip's end:** while busy, the current time. Otherwise `last_turn_at`, falling back to `last_active` for chats
    from before this release.
  - **Parsing:** both fields are typed `number | string` and are parsed as such.
  - **`last_active`** stays as it is, for sorting.
  - **This replaces "No server change"** in §7.
- **The cost chip refreshes after a turn (R1-6):** it refetches `useChatUsage` when `result` changes, as
  `session-details.tsx:77-80` does.
- **Auto when an account doesn't support it (R1-7):**
  - **Checked 2026-12-22:** `claude -p --permission-mode auto` with claude 2.1.354 starts, and init reports
    `permissionMode: auto`.
  - **For other accounts:**
    - **Spawn failure:** if the chat's claude exits before `system/init` and its stderr mentions the permission mode, the
      server restarts it once with `manual` and sets the no-Auto note. The note's text is "Auto isn't available for this
      account or model, so this chat asks before using tools."
    - **Init reports a different mode:** if init reports a mode other than `auto` when `auto` was asked for, the chat
      keeps the reported mode and shows the same note.
  - **Coverage:** this covers first-run and no-folder chats, whose cached model list is empty.
- **The text-file check, exactly (R1-8):** a file counts as text when either of these holds.
  - **No BOM:** its first 8 KB has no NUL byte, and decodes as valid UTF-8 with `TextDecoder('utf-8', { fatal: true })`
    on the first 8 KB, cut back to a character boundary.
  - **UTF-16:** it starts with a UTF-16 BOM (`FF FE` or `FE FF`). Those are accepted, and are decoded to UTF-8 when
    sent inline.

  Nothing else counts as text; there is no single-byte encoding guess.
- **Queued messages keep their uploads pending (R1-9):**
  - **When files move:** a queued message's files are moved only when the message is actually sent (in `writeUser`,
    per R1-4), not when it's queued.
  - **Clean-up:** the pending clean-up skips upload ids referenced by a queued message.
  - **Deleted or replaced queue:** if a queued message is deleted or replaced, its ids stay pending and expire after 24
    hours.
  - **Pulled back into the composer:** its ids are still pending, so re-sending works.
- **Inline limits for the whole chat, not just one message (R2-1):**
  - **Why:** inline documents stay in the conversation and are sent again on every later turn and on resume. Tokens run
    out long before the 32 MB request size does.
  - **The limits in a no-folder chat:**
    - **Text and notebooks:** at most 400 KB each (roughly 100k tokens), and at most 600 KB of inline text in total for
      the whole chat;
    - **PDFs:** at most 10 MB each, and at most 20 MB of inline PDF in total for the whole chat.
  - **The running totals** are kept on the chat's `sessions.json` entry, as `inline_bytes: { text, pdf }`, written in
    `writeUser` when the files are sent. The check runs at upload time against the totals plus the draft, and again in
    `writeUser`.
  - **Over a limit:** the file is refused with "Too large for a chat without a folder. Open a folder to attach bigger
    files." The `parseFiles` route answer is 413 `inline-limit`.
  - **This replaces** the earlier "20 MB in total per message" rule.
  - **Tests:** a 500 KB text file is refused; a second PDF that takes the chat past 20 MB is refused.
- **Document blocks checked against the real CLI (R2-2):** on 2026-12-22, with claude 2.1.354 headless
  (`--input-format stream-json`), a user message carrying a base64 PDF `document` block and a `source.type: 'text'`
  `document` block was read correctly. The answer quoted both files' contents. It's recorded in Assumptions.
- **Smaller points (round 1):**
  - The GET route checks that `uploadId` is 16 hex characters before touching the disk, as well as realpath
    containment (`matchPath` URL-decodes `:name`, `server.mjs:106`).
  - The chip parser reads each "- <path> (<size>)" line from its end, so paths with spaces ("Application Support")
    work.
  - `.ts` files are classified by content, never by MIME type.

- **Fresh review, round 1 (binding; these override earlier text where they differ):**
  - **No restart when Auto fails to start (F1-1):** the "restarts it once with `manual`" path from R1-7 is dropped.
    - **Init reports another mode:** the note shows, as R1-7 says.
    - **The spawn fails before init while the picked mode was `auto`:** the existing fatal error shows, with one more
      line: "If your account doesn't support Auto, set the default mode to Manual in Settings > General > New chats."
      Nothing else changes in `finish()`.
    - **Evidence:** no real stderr sample could be produced; Auto works on the account used for checking.
  - **Inline PDFs are also capped by pages (F1-2):**
    - **The cap:** at most 100 pages of inline PDF per no-folder chat, in total. That's the API's documented per-request
      PDF page limit, and inline PDFs are resent on every turn.
    - **Counting pages:** a rough count of `/Type /Page` objects (not `/Pages`) in the file. If the count is 0, the file
      counts as 1 page, unless the file has `/ObjStm` object streams. In that case those streams are inflated with
      `zlib.inflateSync` and the `/Type /Page` objects inside them are counted too. If that still gives 0, the file
      counts as 1 page per 100 KB, rounded up.
    - **Where it's kept:** `inline_bytes` gains `pdfPages`.
    - **Over the cap:** the same "Open a folder" refusal.
    - **Test:** a fixture PDF with 60 pages, sent twice, is refused the second time.
  - **The model and effort must fit (F1-3):**
    - **At chat start:** if the cached model entry says the effort isn't supported (`supportsEffort === false`, or not
      in `supportedEffortLevels`), the effort is lowered to the highest level the model supports (left out entirely when `supportsEffort === false`), with a one-line
      note.
    - **In Settings:** the Effort options a model doesn't support are disabled, using the same rule as
      `chat-controls.tsx:63-70`, when a cached model list is available.
  - **Worktree starts (F1-4):** `projects.mjs` `startWorktreeChat` (around `:1446`) and the `startInWorktree` route path
    (`chat-routes.mjs:160-163`, `:228`) pass `files` and `controls` through. The files-only title rule applies there
    too: the first file name instead of `'Image'`.
  - **Moving into a project keeps the controls (F1-5):**
    - `continueInProject` copies the folderless entry's `controls` into the project chat's `addChat`.
    - **A resumed chat with no saved picks** (older chats) starts with the Settings defaults, which is consistent with
      "always the Settings default".
  - **Queued files are visible and safe (F1-6):**
    - The queue view returns `files: [{ id, name, size, kind }]`, so the UI shows chips for a queued message and for
      one pulled back into the composer.
    - When a message is queued, each upload's `meta.json` gets `queuedAt`. The pending clean-up skips queued uploads
      younger than 7 days, so no cross-context lookup is needed.
  - **Claude can write in the attachments folder (F1-7):**
    - `--add-dir` grants edit access as well as read, and the Security section now says so.
    - `sh`, `zsh` and `html` move from the open list to the "show in Finder" group, because their default app can be
      changed to Terminal or a browser.
  - **Where the inline check runs (F1-8):**
    - **In `parseFiles`,** before `begin` or `send`: this message's files plus the chat's saved totals. An over-limit
      message gets 413 before anything is spawned or written.
    - **In `writeUser`:** no re-check. A chat's sends are serialized, so the totals can't change in between.
    - **At upload:** only the per-file limits.
  - **Leaks and caps (F1-9):**
    - **Deleting a moved entry whose move went by the brief path** (a new chat id) removes `attachments/<oldId>/`. Only a
      resume move, which keeps the same id, keeps the folder.
    - **Removing a project from the list** leaves chats and files alone, as today.
    - **Pending cap:** raised from 200 MB to 400 MB, so a full message plus another draft fits.
    - **Stale §2 text:** folded into the body.

## Files to Touch

- `packages/cli/src/ui/attachments.mjs`: **create**.
  - `classify`, `safeName`, `ATTACHED_HEADER`, `attachedBlock(files)`;
  - the pending, chat and move helpers;
  - the pending clean-up.
- `packages/cli/src/ui/chat-routes.mjs`: modify.
  - `POST /api/attachments`;
  - `files` on start, send and queue;
  - `GET /api/chats/:id/attachments/:uploadId/:name`.
- `packages/cli/src/ui/server.mjs`: modify. The `raw: true` route option (Buffer body, no JSON parse).
- `packages/cli/src/ui/chat.mjs`: modify. Create the chat's attachments folder before every spawn; pass it as an add-dir.
- `packages/cli/src/ui/claude.mjs`: modify. The chat argv builder takes `addDirs`, the same as `reviewArgs`.
- `packages/cli/src/ui/projects.mjs`: modify.
  - `startWorktreeChat` passes `files` and `controls` through, and uses the files-only title (F1-4);
  - `continueInProject` copies the chat's `controls` (F1-5);
  - the brief-path cleanup (F1-9).

  The chat delete (and the folderless delete, where it lives) removes the
  chat's attachments folder.
- `packages/cli/src/ui/scratch-chats.mjs`: modify. The `SYSTEM_PROMPT` sentence about attached files (they arrive
  inside the message, R1-1), and the folderless delete if it lives here.
- `packages/desktop/src/main.mjs`, `packages/desktop/src/preload.cjs`: modify. `desktop:open-attachment`, with the
  safe-type allow-list (see Security). Anything else is shown in Finder.
- `packages/ui/src/lib/desktop.ts`: modify. `openAttachment(path) => Promise<boolean>`.
- `packages/ui/src/lib/api.ts`, `packages/ui/src/lib/types.ts`: modify.
  - `uploadAttachment(file)`;
  - `files` on start, send and queue;
  - the `Attachment` upload type.
- `packages/ui/src/pages/chat/attachments.tsx`: modify. Any file; uploads; file chips; errors.
- `packages/ui/src/pages/chat/composer.tsx`: modify. Send is disabled during uploads; `files` are passed on.
- `packages/ui/src/pages/chat/message-list.tsx`: modify. Parse the block, then show chips with open/download.
- `packages/ui/src/pages/chat/chat-top-bar.tsx`: modify. `SessionTimeChip` replaces `RunningChip`; `SessionCostChip`
  is added (7b).
- `packages/ui/src/pages/chat/session-details.tsx`: modify. Export the cost and token formatters for the chip.
- `packages/ui/src/pages/chat/chat-page.tsx`: modify. Pass `repoId` and `chatId` to the top bar if needed; drop
  `hideMode={scratch}` (R1-3).
- `packages/cli/src/ui/stream.mjs`: modify. `userMessage` takes `documents` (R1-1).
- `packages/cli/src/ui/transcript.mjs`: modify. Skip `document` blocks on rebuild (R1-1).
- `packages/cli/src/ui/sessions.mjs`: no change; `last_turn_at` goes through the generic `updateChat` (R1-5).
- `packages/cli/test/ui/scratch-chats.test.mjs`: modify.
  - the mode assertion (R1-3);
  - inline documents in a no-folder chat (R1-1);
  - deleting a moved entry keeps the files (R1-2).
- `packages/cli/test/ui/attachments.test.mjs`: **create**.
  - classify: PDF, notebook, UTF-8 text, a binary refused, empty;
  - `safeName` with traversal and control characters;
  - the upload route: 20 MB limit, 415, the answer shape;
  - send with `files`: the block in the text written to claude, the file moved, 400 `bad-file`;
  - `--add-dir` in the argv;
  - the GET route: a path outside the folder gives 404;
  - delete removes the folder;
  - the pending clean-up.
- `packages/cli/test/fixtures/fake-claude.mjs`: modify, only if needed to record argv or stdin for the tests.
- `packages/cli/src/ui/preferences.mjs`: modify. `chatDefaults`: read, validate and write; included in the GET and POST
  routes.
- `packages/cli/src/ui/controls.mjs`: modify. Export a `readChatDefaults()` helper, or keep it in `preferences.mjs`,
  whichever avoids an import cycle. It returns the cleaned picks.
- `packages/cli/src/ui/chat.mjs`, `packages/cli/src/ui/chat-routes.mjs` (already listed above): also:
  - the new-chat picks come from Settings;
  - the scratch Manual override is removed;
  - the Auto fallback and its note;
  - no `writeDefaults` of picks;
  - `controls` on `POST /api/chats`;
  - no scratch-mode 400.
- `packages/ui/src/pages/settings-page.tsx`: modify. The "New chats" group.
- `packages/ui/src/pages/chat/chat-controls.tsx`, `packages/ui/src/pages/chat/no-folder-new-chat.tsx`, the project
  New chat page: modify.
  - Pickers on a New chat screen hold draft picks, seeded from the Settings defaults, and send them with the first
    message.
  - The no-Auto note.
  - The builder finds the project New chat page's file by its use of the controls pickers.
- `packages/cli/test/ui/chat-controls.test.mjs` (or the existing controls test file): modify.
  - a new chat starts with the Settings defaults;
  - a folderless chat starts in Auto;
  - changing a chat's controls doesn't change the next chat;
  - Auto is not supported, so Manual plus the note;
  - `controls` on start;
  - the preferences validation.
- Tests that assert the old "repo remembers picks" or the scratch Manual rule: modify to the new behaviour.
- `packages/ui/src/components/markdown.tsx`: modify. The Copy button in `CodeBlock`; the desktop `pre` uses `CodeBlock`.
- `packages/ui/src/components/copy-button.tsx`: **create**. A small shared button with the check/"Copied" state and the
  failure toast. The existing copy in `pages/chat/notices.tsx:228` may adopt it.
- `packages/ui/src/pages/chat/message-list.tsx` (already listed): also the "Copy reply" button under finished replies.
- `packages/desktop/CHANGELOG.md`: modify. Four entries.

## Behavior & Edge Cases

- **A file named like an image but not one** (`photo.png` with text inside): the UI picks the path by MIME type. A
  non-image MIME goes to upload, and `classify` judges it by content.
- **The same file twice:** two uploads, two ids, two chips.
- **Upload succeeds, send fails** (for example claude missing): the uploads stay pending and the draft keeps the chips,
  so a retry works. They expire after 24 hours.
- **The phone uploads** through the same route. Its auth is the existing session cookie.
- **A chat continued after a restart:** the add-dir is passed on every spawn, so older files stay readable.
- **A file deleted on disk later** (data folder cleared): the chip still shows. Open gives "That file is no longer
  there.", and the GET route gives 404.
- **A worktree chat:** files are stored in the app-wide folder, and the add-dir is absolute, so the worktree doesn't
  matter.
- **The session chip for a chat whose `created` is missing or unparseable:** the chip is hidden.
- **The clock moves backwards, or `last_active` < `created`:** shown as "0s".

## Constraints

- Released template hashes are untouched. No template changes are planned.
- Nothing in a repo's checkout changes: files live in Shipline's data folder.
- The JSON body limit stays as it is. Files use the raw upload route.

## Security

The answers to the security-requirements interview (2026-12-22) are folded in here.

- **Assets and data:**
  - **Attached files:** the user's own files, which may contain code, logs and personal data. They're stored in
    `$SHIPLINE_HOME/attachments/pending/<uploadId>/` and `…/attachments/<chatId>/<uploadId>/`.
    - Never inside a repo, so never committed.
    - Never sent anywhere except to the local Claude Code process, which reads them.
  - **The chat defaults:** stored in `ui-preferences.json`, not secret.
- **Roles:** one person, using the laptop app or the CLI's browser UI, plus phones paired to it.
  - **Uploading and downloading:** a phone may do both (the user's decision).
  - **Changing the chat defaults:** laptop only, like the other preferences (`laptopOnly`, `http.mjs:79`).
  - **Deleting a chat, and its files with it:** laptop only for folderless chats (plan A, F1-6). Project chats follow plan
    A's delete rule.
- **Ownership rules:**
  - **An attachment** belongs to the chat it was sent in.
    - The GET route serves it only when `:id` is a chat of the request's context (`requireChat`).
    - The resolved realpath must be inside `$SHIPLINE_HOME/attachments/<that id>/`.
  - **A pending upload** belongs to the context it was uploaded to. `parseFiles` accepts an upload id only if
    `pending/<uploadId>/` exists and was written for this context: the server records `{ context: app.id }` in a
    `meta.json` next to the file, and checks it.
- **Entry points:**
  - **`POST /api/attachments`:** authenticated (the existing cookie or token, laptop or paired phone). Identity comes
    from the server's auth middleware.
  - **`GET /api/chats/:id/attachments/:uploadId/:name`:** authenticated, same auth.
  - **`files` on start, send and queue:** authenticated (the existing routes).
  - **`GET` and `POST /api/preferences` (`chatDefaults`):** authenticated. The POST is laptop-only.
  - **IPC `desktop:open-attachment`:** app renderer only (`senderIsApp`).
  - **Clean-up of pending uploads:** server-internal, at start and on upload.
- **Secrets:** none new.
- **Abuse cases and limits:**
  - **Size:** 20 MB per upload, enforced by `maxBody` while reading. The body stops being read past the limit, with
    413.
  - **Waiting space:** pending uploads are capped at 400 MB in total. An upload over the cap gets 413 `pending-full`,
    "Too many unsent files; send or remove some first."
  - **Per message:** 10 files at most.
  - **Empty files** are refused.
  - **Names:** a name with `/`, `\`, NUL, control characters, `.` or `..` can't escape the folder. The safe name is
    built from the base name, and the folder name is a server-generated random id. The client never chooses a path.
  - **Types:** judged by content. A binary that isn't a PDF is refused (415).
  - **Download:** with `Content-Disposition: attachment` and `X-Content-Type-Options: nosniff`, a text file with
    HTML or script in it is never rendered in Shipline's origin.
  - **Opening on the laptop (the user's decision: safe types open, the rest go to Finder; the F1-7 removals apply):**
    - `shell.openPath` is used only when the extension is in an allow-list:
      - documents: `pdf`, `txt`, `md`, `csv`, `tsv`, `json`, `jsonl`, `log`, `yaml`, `yml`, `toml`, `xml`, `ipynb`;
      - code: `js`, `mjs`, `cjs`, `ts`, `tsx`, `jsx`, `py`, `rb`, `go`, `rs`, `java`, `kt`, `swift`, `c`, `h`, `cpp`,
        `hpp`, `cs`, `php`, `sql`, `css`, `scss`, `vue`, `svelte`, `env.example`, `ini`, `conf` (no `sh`, `zsh` or `html`: F1-7).
    - **Everything else** is shown with `shell.showItemInFolder`, never opened. That includes `.command`, `.tool`,
      `.terminal`, `.webloc`, `.fileloc`, `.inetloc`, `.app`, `.pkg` and files with no extension.
  - **Claude's reach:** the `--add-dir` covers only `attachments/<chatId>/` of that chat, never the parent
    `attachments/` folder or another chat's.
    - **Write access:** it grants write as well as read, so Claude can change files there. That's why script and HTML
      types are only shown in Finder.
- **LLM risks:**
  - **Prompt injection from attached files:** a file's contents are untrusted input to Claude. That's the same as in
    Claude Code. The existing guardrail hooks (deny-list rails) still run in every mode.
  - **Auto mode by default** (the user's decision): Claude's Auto classifier decides which tool calls run without
    asking. That raises the impact of injection compared with Manual.
    - The hard rails still block what they block.
    - Chats without a folder keep their tool deny list.
    - The user can set Manual as the default in Settings.
    - The "New chats" Mode description says so: "Auto lets Claude decide which tools are safe to run without asking".
- **Acceptance checks** (in `attachments.test.mjs` unless stated):
  1. Without auth, the upload and GET routes return 401.
  2. A 21 MB upload gets 413 and nothing is written.
  3. Uploads past 400 MB pending get 413 `pending-full`.
  4. Names such as `../../x`, `a/b`, `..` and one with a NUL are stored under the safe name inside `pending/<id>/`.
  5. A zip and a PNG body uploaded as a file get 415 / 400 `use-image`.
  6. GET with another chat's id, or a path that a symlink points outside the folder, gives 404.
  7. A GET answer has `Content-Disposition: attachment` and `nosniff`.
  8. An upload id from another context, on send, gives 400 `bad-file`.
  9. The argv has `--add-dir` for exactly `attachments/<chatId>`.
  10. The desktop open handler: an allow-listed `.pdf` → `openPath`; `.command` and no-extension → `showItemInFolder`;
      a path outside `attachments/` → refused. This is a unit test of the extracted decision function in `main.mjs`, or
      a by-hand check if Electron can't be unit tested here.
  11. A phone (device) can upload and download, and can't change `chatDefaults` (403).

## Verification

- `pnpm test:cli`, with the new `attachments.test.mjs` and the changed tests, all pass. The UI `tsc` and
  `format:check` are clean.
- **By hand in the app** (dmg):
  1. Attach a PDF, a CSV and a `.ts` file to a project chat. Claude answers about each without a permission prompt.
  2. Click a chip: the file opens in Preview or the editor.
  3. Restart the app and reopen the chat: the chips are still there, and the time chip shows start to last activity.
  4. Attach a `.zip`: it's refused with the message.
  5. Attach a 25 MB log: it's refused.
  6. Do the same in a chat without a folder.
  7. From a paired phone, attach a file and download it from the chip.
  8. Delete the chat: its attachments folder is gone.
  9. Watch the header: the time grows while Claude works, with a spinner, and stops when the turn ends.
- **Cost chip, by hand:** a chat with usage shows "$x.xx" next to the time. Hovering shows tokens, and clicking opens
  its usage page.
- **Copy, by hand:** copy a code block, then a whole reply, and paste each into a text editor. The text matches exactly,
  and the check shows briefly.
- **Chat defaults, by hand:**
  - A new chat shows Opus, High and Auto.
  - Change them in Settings: the next new chat uses the new values.
  - Change a chat's mode: the next chat still starts with the Settings values.
  - A No-folder chat starts in Auto.
- `pnpm desktop:smoke` is ok.

## Open Questions

None. Decided by the user on 2026-12-22: older chats with no saved picks resume with the full Settings defaults, Auto
included (F1-5 stands as written).

Earlier: none. "Make this a project" was checked (`projects.mjs:771` `moveChat` keeps the chat id and copies only the session
file), which is why files live in the app-wide `attachments/<chatId>/` folder.

## Review log

### Round 1 (reviewer verdict: changes needed)

| ID | Severity | Finding | Response |
|---|---|---|---|
| R1-1 | blocker | No-folder chats deny `Read`, so they can't read files by path | **Asked the user:** files go inside the message there (document blocks); the deny list is unchanged. |
| R1-2 | major | Deleting a "moved to X" no-folder entry would wipe the project chat's files | **Fixed:** remove only when there's no `movedTo`; test. |
| R1-3 | major | No-folder chats get Auto but the mode picker stays hidden | **Fixed:** drop `hideMode={scratch}`; comment and test updated. |
| R1-4 | major | The move point is unpinned; the retry promise fails; the worktree context; the files-only title | **Fixed:** move and append in `writeUser` after preconditions; ids passed; worktree accepts its main checkout's uploads; the block goes last; the title is the first file name. |
| R1-5 | major | `last_active` is also written on end and resume | **Fixed:** a new `last_turn_at`; the chip uses it. |
| R1-6 | minor | The cost chip is stale after a turn | **Fixed:** refetch on `result`. |
| R1-7 | question | Does `--permission-mode auto` start on every account? | **Answered with evidence:** it starts on claude 2.1.354 (init `permissionMode: auto`); added a retry in Manual plus a note when the spawn fails or init reports another mode. |
| R1-8 | minor | The text check is ambiguous | **Fixed:** an exact rule; UTF-16 with BOM accepted. |
| R1-9 | minor | Queued messages' files | **Fixed:** moved only when sent; pending ids referenced by a queue are kept. |

### Round 2 (reviewer verdict: changes needed, for R2-1)

The reviewer confirmed every round-1 fix in the plan itself and accepted the R1-7 evidence.

| ID | Severity | Finding | Response |
|---|---|---|---|
| R2-1 | major | Inline documents stay in the conversation, so a per-message cap still lets a chat break for good | **Fixed:** chat-wide inline totals (text 400 KB each and 600 KB per chat; PDF 10 MB each and 20 MB per chat), checked at upload and send; tests. |
| R2-2 | minor/question | `document` blocks through stream-json are untested | **Answered with evidence:** a real run read both a PDF and a text document block; recorded in Assumptions. |
| R2-3 | minor | `scratch-chats.mjs` is listed as optional | **Fixed:** definite (`SYSTEM_PROMPT`). |

### Round 3 (reviewer verdict: minor only)

- **Old R1-1 limit wording:** fixed. The bullet now points to the R2-1 limits.
- **PDF pages:** accepted as written. Claude's errors show as a chat error. A page cap of about 100 pages per chat is a
  follow-up if testing shows a need.

First reviewer stopped. The stakes are high, so a fresh review follows.

### Fresh review, round 1 (verdict: changes needed)

| ID | Severity | Finding | Response |
|---|---|---|---|
| F1-1 | major | The Manual restart doesn't fit `begin`/`finish`; no stderr sample | **Fixed:** the restart is dropped; the fatal error gets a hint line; the init-mismatch note stays. No sample could be produced. |
| F1-2 | major | Inline PDFs are capped by size only; the page limit breaks a chat | **Fixed:** 100 pages per chat (a rough `/Type /Page` count); test. |
| F1-3 | minor | Model and effort mismatches | **Fixed:** lowered with a note at start; unsupported options disabled in Settings. |
| F1-4 | minor | The worktree start path is missing | **Fixed:** added to Files to Touch, with the title rule. |
| F1-5 | minor | A move loses the controls | **Fixed:** they're copied; a resume with no picks uses the Settings defaults. |
| F1-6 | minor | The queue view and clean-up can't see queued files | **Fixed:** `files` in the queue view; `queuedAt` in meta, skipped for 7 days. |
| F1-7 | minor | `--add-dir` is writable; `sh`, `zsh` and `html` open directly | **Fixed:** stated in Security; those types go to Finder. |
| F1-8 | minor | The inline check's place and failure are undefined | **Fixed:** in `parseFiles` before spawn or send; no re-check in `writeUser`. |
| F1-9 | minor | Orphan folders; the pending cap; stale text | **Fixed:** brief-path cleanup, 400 MB, §2 folded. |

### Fresh review, round 2 (verdict: minor only)

- **F1-1 to F1-9:** the reviewer confirmed all of them in the plan. F1-8 was conceded after checking the queue path.
- **PDF page count with object streams:** fixed. Inflate `/ObjStm` and count; otherwise 1 page per 100 KB.
- **Effort wording:** fixed. Lowered to the highest supported level; left out when `supportsEffort === false`.
- **The cap typo:** fixed (200 → 400 MB).
- **Old chats would resume in Auto (caused by F1-5):** the user decided they resume in Auto.
