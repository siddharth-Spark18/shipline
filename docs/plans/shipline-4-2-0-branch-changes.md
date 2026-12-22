# Shipline 4.2.0: the panel's Changes show the whole branch

**Status:** Approved
**Stakes:** normal (read-only git queries, one additive API field)
**Release:** 4.2.0. Built after plan 3, which is editing `tasks.mjs` and the task panel, and before plan 4.

## The request

> "one more thing we need to fix that is the changes that we show in the right sidepanel are only the uncommitted ones, not the ones we did in that branch compared to base branch"

Chosen behaviour: show everything since the branch left its base, committed and uncommitted together, with an "All changes /
Uncommitted" switch. On the base branch itself, only uncommitted changes and no switch.

## Cause

- `collectChanges` (`packages/cli/src/ui/tasks.mjs`) lists `git status`, and `fileDiff` (`git.mjs`) compares with `HEAD`. A
  file leaves the list as soon as it is committed.
- The task's `+/−` count uses `diffStatSince(base_commit)`, which includes commits. So after a commit the panel can show a
  count above an empty list.

## Success criteria

1. After committing on a branch, the file is still listed under All changes with its full diff from the base.
2. The list matches the pull request's "Files changed", plus uncommitted and untracked files.
3. The Changes row's count equals the sum of the All changes list.
4. Uncommitted shows exactly what the panel shows today.

## Scope

**In:** the panel's Changes view, its count, and the diff behind each file.
**Out:** choosing another base; per-commit views; the Files tab's markers, the new-chat uncommitted chip and worktree cleanup,
which are about uncommitted work and stay as they are.

## Decisions

1. **The base branch:** the open pull request's base when there is one (`gh pr view` also asks for `baseRefName`; the
   cached value is used, never a new `gh` call from the task view), else the default branch (`lib.defaultBranches`).
   `origin/<name>` and `<name>` are both tried and the most recent merge-base wins, as `scopeBase` in `lib.mjs` does.
2. **The comparison:** `git diff --name-status -M -z <merge-base>` and `--numstat` against the working tree, plus untracked
   files. A file changed and then changed back isn't listed.
3. **API:** `GET /api/tasks` and the `tasks` event gain `branchChanges: { base: string, changes: Change[], diffStat } | null`.
   `changes` stays the uncommitted list, so other readers don't change. `null` when on the base branch, on a detached
   HEAD, in a repo with no commits, or with no merge-base; the panel then behaves as today.
4. **Diffs:** `GET /api/file?mode=diff&against=base` returns the file's diff from the merge-base. The server works out the
   base itself; the request never carries a ref. The path must be in `branchChanges`, else 404. Deleted and renamed files
   work. The binary and size limits are the same as today.
5. **Cost:** the merge-base is cached per root by HEAD and the base ref's commit; the lists use the same short cache as
   `diffStatSince`.
6. **The panel:** the existing small `Switch`: "All changes" (default) and "Uncommitted", with "Compared with main" beside it.
   The choice is kept while the panel is open. A file link opens the view that contains the file; if it is in neither, the
   file itself. Stepping with `j` and `k` follows the list on screen.
7. **Counts and empty text:** the Changes row shows the branch total. "No changes compared with main." or "No uncommitted
   changes."
8. **The commit prompt** opens All changes, since that is what the pull request will contain.

## Files to touch

- `packages/cli/src/ui/tasks.mjs`: **modify**. `branchChanges`, the `against=base` diff.
- `packages/cli/src/ui/git.mjs`: **modify**. `mergeBase`, and `fileDiff` with a base.
- `packages/cli/src/ui/pr.mjs`: **modify**. `baseRefName`, and the cached base for a root.
- `packages/ui/src/lib/types.ts`, `lib/api.ts`, `lib/events.ts`: **modify**. The field; the diff's query key includes what it
  compares against.
- `packages/ui/src/components/review-panel.tsx`: **modify**. The switch, the list, the empty text.
- `packages/ui/src/components/changes-view.tsx`: **modify**. The lazy diff takes what it compares against.
- `packages/ui/src/components/task-panel.tsx`, `packages/ui/src/pages/chat/chat-page.tsx`: **modify**. Pass the data, the count.
- `packages/cli/test/ui/tasks.test.mjs`: **modify**. The cases below.
- `scripts/a11y.mjs`: **modify**. Both views, desktop and phone.
- `packages/desktop/CHANGELOG.md`: **modify**.

## Behavior & edge cases

Each has a test: committed only; committed then edited again (one row, one combined diff); untracked; deleted in a commit;
renamed; changed then reverted; the base branch moved ahead (its new commits are not listed); base only on `origin`; on the
base branch; detached HEAD; no commits; a path outside the list with `against=base` (404).

- **A branch cut from another feature branch with no pull request** compares with the default branch, so it also lists the
  parent's work. Opening the pull request against the parent corrects it.

## Security

Security: no sensitive surface. The same authenticated routes and the same user's repo; paths stay limited to the listed
files, and refs are never taken from the request.

## Verification

`pnpm test:cli`, UI typecheck, format, `pnpm a11y --no-build`. By hand: on a branch with one commit and one uncommitted edit,
the panel lists both, the switch narrows to one, and the list matches the pull request.

## Open questions

None.
