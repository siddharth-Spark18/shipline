# Shipline rules

One section per step of the Shipline standard path. `node .shipline/bin/stage.mjs` prints a step's section when a task starts or moves to that step, so an edit here takes effect straight away and costs nothing per request. Edit freely, or run `/shipline-setup` to tailor these to this repo. Keep the `## <Step>` headings as they are: they are how a step finds its section.

## Understand

- Read the request. If it names a ticket (a key such as PROJ-12, or a URL), fetch it with whatever is connected: the Atlassian or Linear MCP, `gh issue view <n> --json number,title,body,labels,url,state`, or another tool this session has. Read only: never create, edit or comment on tickets. If nothing can fetch it, ask the developer to paste it, and note "pasted by the developer" in the brief.
- Save `brief.md` in the task folder: the ticket facts (title, description, links, labels, linked tickets), the acceptance criteria copied as written (a checklist; if the ticket has none, say so instead of inventing them), what the ticket says is out of scope, and the questions and answers.
- Ask open questions in chat. Ask only those whose answer changes what you build; if it would not, decide and move on. Check the ticket and the code first, and don't ask what they already answer. Group related questions in one AskUserQuestion with concrete options, your recommended choice first. Record each question and the developer's answer in `brief.md`.
- For a bug, reproduce it before anything else: the exact steps, the expected and the actual result, the environment (version, branch, OS, data), and the error messages and logs as they appeared. Use a failing test when that is practical, otherwise a command or sequence a person can repeat. If you can't reproduce it, say what you tried and ask for more detail.
- Don't change code in this step.

## Explore

- Read the code that is relevant to the task: the files and functions it touches, their callers, similar features that already exist, and the conventions around them. Don't guess how something works when you can open the file.
- Note what the work can build on and what is missing, and name the risks and dependencies: other teams, services, data or migrations, permissions. If the work looks not feasible, stop and tell the developer, with the blockers and alternatives.
- Nothing needs writing here. Carry what you learned into the plan.

## Plan

- Write the plan at the path `stage.mjs` prints as the Document (by default `docs/plans/<task>.md` in the repo; with `plans_dir: false` it is `plan.md` in the task folder) with: the scope (the goal, what is in and out of scope); `## Files to touch` (each file marked create, modify or delete: `stage.mjs check` compares the changed files with this list); the behavior and edge cases (error handling, empty states, what happens to existing data and callers); and the verification (how each acceptance criterion will be checked).
- No code in the plan. Describe what changes and why, not how each line looks. Build on what the repo already does: name the existing code, patterns and helpers to reuse, so a second way of doing the same thing isn't introduced. Keep the scope to what was asked; put extra ideas under out of scope.
- For a bug, name the root cause: the cause itself and file-and-line evidence someone else can check. Trace it from the symptom back to the first thing that goes wrong, say what else it affects, and check it against the reproduction (if fixing it would not make the failing case pass, it is not the cause). Separate what you verified from what you suspect.
- For UI work, also produce wireframes: ask the wireframe-proposer agent when it is installed. Follow the existing UI (its components, spacing, colors and wording), show every state (empty, loading, error, filled) and label each variant. Save them at the Wireframes path `stage.mjs` prints (by default `docs/plans/<task>.wireframes.html`, next to the plan).
- Ask the developer to approve the plan with the question `stage.mjs` prints, word for word, with AskUserQuestion. On "Not yet", revise the plan and ask again. For a small change, state a one-line plan instead and don't ask.

## Build

- Implement the plan, with the builder agent when it is installed. Follow the repo's patterns: naming, file layout, error handling, state management and style. Read the surrounding code before editing it, and match its conventions even when you would do it differently.
- Keep the diff to the files the plan lists. If another file genuinely has to change, change it and say why. Don't add dependencies, refactors or features the plan didn't ask for, and handle the plan's edge cases, not just the main path.
- For a bug in a repo with tests, write a failing test first: one that reproduces the bug and fails on the current code. Then make the smallest change that fixes the cause, and don't fix unrelated problems on the way.
- Add or update tests for the new behavior.
- Work on the branch `stage.mjs` suggested at the start (create it before editing source) unless the developer says otherwise. Don't commit or open a pull request in this step.

## Test

- Run `node .shipline/bin/stage.mjs check`: it runs the test, lint and build commands set in `.shipline/config.yml` and records the results. Use the Bash tool's maximum timeout (`timeout: 600000`), or run it in the background for a slow suite. Skip commands that are not set, and say so.
- Fix what fails and rerun it. Rerun it after any change to the code. If a failure can't be fixed here (it needs a service or a secret that isn't available), tell the developer plainly.
- `check` prints a `Scope:` line: the test, lint and CI files this change edits and the files outside the plan's "Files to touch". Tell the developer plainly what was edited and why (a test you changed to match new behavior is different from one you weakened to get green). Don't touch tests, lint or CI config just to make a check pass.
- Never run the test, lint or build commands in place of `check`, and never edit its results.

## Verify

- Check the result against each acceptance criterion, with evidence: a test, a command's output, or something you saw. Write `verification.md` in the task folder: a checklist (each criterion with its evidence and whether it holds), then a step-by-step test plan for the developer (what to do, what to expect), including the edge cases from the plan.
- For UI work, run the app and check it in a browser, including the empty, loading and error states, when the tooling allows it; otherwise say plainly what could not be checked. When `stage.mjs` prints a `Dev app running at <url>` line, the developer started the app from Shipline: use that URL instead of starting another dev server.
- If something fails or can't be verified, say so. Don't mark a criterion as met without evidence.
- Then always ask the developer, with AskUserQuestion, whether to run the QA agent (qa-bug-hunter) on the change. Run it only if they say yes.

## Self-review

- Review the diff (`git diff` against the merge-base of the base branch): the reviewer agent when it is installed, otherwise yourself. Look at correctness, scope creep, edge cases, security, the repo's conventions, and leftovers (debug output, unrelated edits, files outside the plan).
- Fix what you find, and rerun `stage.mjs check` if the code changed.

## Commit & PR

- Always ask the developer "Ready to commit and raise the PR?" with the question `stage.mjs` prints, word for word, with AskUserQuestion, before you commit anything. Don't commit until they answer yes; on "Not yet", ask what should change.
- Commit with a clear conventional message (the plan and wireframes in the repo are part of the commit): the task type as the prefix (`feat`, `fix`, `chore`, `docs` or `refactor`), an optional scope, and a short summary in the imperative. Work on the branch named by `branch_pattern` in `.shipline/config.yml`; never push to the default branch.
- Open the PR with `gh pr create`, using the developer's own credentials, with a description: a summary of the change, a test plan (from `verification.md`), and anything reviewers should look at closely. When the plan and wireframes are in the repo (the paths `stage.mjs` printed), include them in the commit and link them in the description with relative links: "Plan: `docs/plans/<task>.md` · Wireframes: `docs/plans/<task>.wireframes.html`" (leave out the wireframes when none were written). Don't link `brief.md` or `verification.md`; they're local. Put the ticket key in the title or description, and `Closes #<n>` for a GitHub issue.
- Don't force-push or rewrite history that others have.
- In a non-interactive run (`SHIPLINE_NONINTERACTIVE=1`) the questions can't be asked: report that and stop before committing.

## PR follow-up

- Run `node .shipline/bin/stage.mjs pr-feedback` when the developer asks to address the PR's feedback (or Shipline's "Address the new PR feedback" message arrives). It prints only what is new since its last run (unresolved review threads and comments from people and bots, reviews requesting changes, failing checks with the tail of their logs, the merge state) and records it as seen; `--all` prints everything still open. Read it, plan the fixes, and say so and ask first when one changes the direction of the work.
- Before the first fix of a follow-up, ask once with AskUserQuestion: "Push fixes to the PR as I make them, or ask you before each push?", with the options "Push as you go" and "Ask before each push", word for word (`stage.mjs` prints it at this step). Keep that answer for the rest of this follow-up; ask again only if the developer starts a new follow-up later.
- Address each item: make the change and rerun `stage.mjs check`. Never push when `check` fails. With "Push as you go", then commit (the task type as the prefix) and push. With "Ask before each push", ask "Push these fixes and reply to the comments?" with the options "Yes, push and reply" and "Not yet", word for word, each fix round (the newest answer replaces the last), and commit and push only on yes. After pushing, reply on each addressed thread with what changed: `gh api repos/{owner}/{repo}/pulls/<n>/comments/<comment id>/replies -f body="..."` for a review thread (the id `pr-feedback` printed), or `gh api repos/{owner}/{repo}/issues/<n>/comments -f body="..."` for a general comment. If a reply fails, say which threads you could not reply to; the push still counts. If the push is refused, report it; don't retry in another form.
- A failing check: read the log `pr-feedback` printed, fix the cause, run `check`, then the push step above.
- A merge conflict: ask "PR conflicts with <base>. Merge <base> into this branch and resolve?". On yes, `git fetch`, merge `origin/<base>` into the branch (a merge, never a rebase), resolve the conflicts, run `check`, then the push step above. No force-push is needed or allowed.
- Never resolve threads, approve, or merge the PR.
- When `pr-feedback` reports the PR merged, run `node .shipline/bin/stage.mjs finish`. When it reports the PR closed without merging, ask the developer whether to finish the task or keep it open. Otherwise the task stays open until the developer says it is done.
