# Troubleshooting

Common problems and what to do.

[Back to the README](../README.md)

- **A hook warning appears at session start or on a tool call.** Read it: it names the problem (a config
  that doesn't parse). A config.yml that can't be read keeps the guardrails on with their
  defaults ("guardrails are using their defaults"); fix the file shown, or open **Settings > Workflow** in the Shipline app.
- **"Shipline <hook> hook crashed: ...".** One of the hooks (`guard`, `session-start`, `prompt-submit`,
  `record-answer`) threw, usually because a file in `.shipline/bin/` was edited or half-updated. Claude keeps working
  but that hook's checks are off for the call, and the message repeats until it is fixed. Update the workflow from the
  Shipline desktop app (All projects, the repo's `...` menu, **Update workflow...**), or ask whoever added Shipline to the
  repo to update it, or fix the error it quotes. The app is macOS only: on Windows or Linux, ask the repo's owner.
- **"Update workflow..." says the hook scripts have local edits.** The scripts in `.shipline/bin/` must be updated together.
  Save your edits, restore the scripts to the shipped version (delete your changes, or the files, in a branch), update again,
  then re-apply your edits. See [Update a committed workflow](install.md#update-a-committed-workflow).
- **A tool call was denied.** A guardrail fired (no hook blocks a step order). Run
  `node .shipline/bin/stage.mjs explain`: it shows the last denial or question of the session, the rule behind it and the
  way past it. Tell the developer what you wanted to do, or change the rail in **Settings > Workflow**; don't work around it.
- **A task started in the main checkout isn't visible in a Claude Code worktree.** Each worktree has its own task store
  until the store is shared between worktrees; start or resume the task from the worktree.
- **"This repo has part of a Shipline setup; remove these files first."** **Commit workflow to repo...** found some of
  Shipline's files in the repo but not a whole setup. Remove the files it lists (see
  [Removing Shipline from a repo](#removing-shipline-from-a-repo)), then try again.
- **A repo shows "Needs reinstall" or "pre-1.0 Shipline".** It was set up before 1.0. Choose **Update workflow...** on its
  card in All projects; task data in `~/.shipline` is kept.
- **"Newer Shipline".** The repo was set up by a newer Shipline than this app. Update the Shipline app (the banner offers
  the download, or get it from the [Releases](https://github.com/siddharth-Spark18/shipline/releases)). That repo isn't
  served until then; the others are.
- **A repo shows "Folder not found".** The folder (or its `.shipline/config.yml`) is gone: it was moved, renamed or
  removed. It is never removed from the list automatically; use **Remove from list** on its card in All projects (or in
  Settings > About & diagnostics), then open the folder again in its new location.
- **A task seems lost.** Tasks are stored outside the repo, keyed by the repo's main checkout path: in the app's data
  folder (`~/Library/Application Support/Shipline`), or in `~/.shipline/projects/` for a repo with Shipline committed. If
  you moved or renamed the repo folder, the repo is a new project and starts with no task history; the old data is still in
  the store folder named after the old path, and you can copy its contents into the folder named after the new path (with
  the app quit). Also check you are on the same machine and `SHIPLINE_HOME` is unchanged.
- **Old task data piling up.** The stores of repos that no longer exist stay in the data folder. Delete the folders of repos
  you no longer use under `projects/` (with the app quit); a store whose repo still has Shipline should be kept.
- **Installed in a monorepo package.** Claude Code loads the hooks only when it starts in the folder that has
  `.claude/settings.json`, so start it there, or commit the workflow at the repo root.
- **Windows (a committed workflow used in a terminal).**
  - Install [Git for Windows](https://git-scm.com/download/win); Claude Code itself requires it.
  - The hook command is `node "$CLAUDE_PROJECT_DIR/.shipline/bin/run-hook.mjs" <hook>`, which relies on Claude Code
    running hooks through Git Bash. If hooks show an error, please report it.
  - Task data is in `%USERPROFILE%\.shipline`. A repo at `C:\Users\you\repo` is stored in a folder named like `C--Users-you-repo-<hash>`.
  - Existing CRLF files keep CRLF when Shipline saves them; new files use LF.

## Removing Shipline from a repo

There is no remove command: the app only adds and updates the committed workflow. To take it out of a repo, delete these
by hand, then commit the removal:

1. The `.shipline/` folder.
2. The agents Shipline installed in `.claude/agents/`: `planner.md`, `builder.md`, `reviewer.md`, `qa-bug-hunter.md` and
   `wireframe-proposer.md`. Keep any of those names that you wrote yourself.
3. The skills `.claude/skills/shipline-workflow/` and `.claude/skills/shipline-setup/`.
4. In `.claude/settings.json`: the hook entries whose command runs `.shipline/bin/run-hook.mjs` (under `SessionStart`,
   `UserPromptSubmit`, `PostToolUse` and `PreToolUse`), and the allow rules `Read(~/.shipline/**)`, `Edit(~/.shipline/**)`
   and `Bash(node .shipline/bin/stage.mjs:*)`. If nothing else is left in the file, delete it.
5. In `CLAUDE.md`: the block from `<!-- shipline:start -->` to `<!-- shipline:end -->`, markers included.

If the app lists the repo, use **Remove from list** on its card in All projects. The repo's task data is not in the repo: it
stays in the data folder until you delete it (`~/.shipline/projects/<repo path>/` for a repo with Shipline committed).
