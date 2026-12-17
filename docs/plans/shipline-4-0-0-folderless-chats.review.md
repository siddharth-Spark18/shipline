# Plan review: shipline-4-0-0-folderless-chats

**Verdict:** Ready after must-fixes (4). The report was returned in chat and saved here by the coordinator.

## Must-fix
1. **Scratch context wiring.** Name the exact routes, say how `chat-<id>` ids are resolved in `projects.mjs`, and say
   how `machineFlags` is selected for `scratch` (today it is tied to `MACHINE` mode).
2. **Tool surface.** Only Edit/Write/MultiEdit/NotebookEdit/Bash are denied. Read/Glob/Grep could read any file through
   approval cards. State the intended surface, the permission mode and the permission-prompt tool.
3. **The relay knows the chat is folderless.** Say how the MCP config carries that (an env var or an arg) and how the
   relay POST identifies `chat-<id>`.
4. **Resume and the sessions model.** Give the new project's chat id and session entry shape, how the "continue"
   message is sent, and how history and the title display against the new root.

## Optional
- How a failed resume is detected (for the brief fallback).
- Cmd+N "no project open": is that `#/` only?
- The "Moved to <project>" name source (the folder basename).
- The create body shape typo (`name?/email? identity`).
- A message sent while an offer card from the header button is open.
- Drop `claude.mjs` from Files to Touch, or state its condition.
- A validation rule for `projectsLocation`.

## Files-to-touch check
All modify paths exist, and the creates are fine. Possibly missing:
- `src/ui/chat-routes.mjs`;
- `src/ui/sse.mjs`;
- `src/ui/machine-routes.mjs`, which may or may not be touched;
- `src/ui/git-init-safety.mjs`, which needs a skip-`has-repos` option.
