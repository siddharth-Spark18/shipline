# How the maintainer actually uses Claude Code (2026-11-27)

Input for simplifying Shipline (dropping fixed workflows for a library of stages arranged per task).

## Method

Local analysis of `~/.claude`:
- **Scope:** 291 sessions across 37 projects. Aggregate tool, agent, skill and slash-command counts come from every transcript.
- **Prompts read:** only what the maintainer typed, read in order. Claude's replies were not read.
- **Projects read closely:**
  - rts-saas-frontend, a client project: 376 typed messages;
  - coding-platform: 145;
  - brown-bg-tracker, a POC that used an early Shipline: 49.
- **Excluded as noise:** 161 automated claude-mem observer sessions and the Shipline probe/test sessions.
- **Caveat:** the client project dominates the sample.

## The real loop (rts-saas-frontend)

1. **Intake is rarely a ticket.** Requirements arrive as:
   - a pasted meeting transcript;
   - screenshots ("check my latest screenshot in Desktop");
   - downloaded docs;
   - a pasted list of points.

   Jira is mentioned, but transcripts and screenshots are what actually get used.
2. **Understand first.** "Where does this number come from?", "Is this frontend or backend?", "What changed on 28 Oct?", "Will this break anything for existing roles?"
3. **Questions go to a person.** "Give me the list of questions in the chat, I will ask them to the client." The answers come back days later, from a meeting.
4. **Documents for non-technical readers.** Artifacts and `.docx` explaining options, roles and changes, rewritten until a client can follow ("simplify the doc for non-technical person").
5. **Wireframes as variants, iterated many rounds.** "I like the compact one, but…", "remove the map-led variant".
6. **Plan, then build.** The `/plan` skill was used 58 times; feature-builder 105 times.
7. **Run it and test it by hand.** This is the strongest signal:
   - "let's run the server";
   - "restart the frontend, I updated the env";
   - "give me a step-by-step test plan";
   - "I'll test it myself";
   - "if I log in, can you do the testing for me?"

   "server" appears in 127 prompts.
8. **Review the branch.** "Did we change any logic?"
9. **Commit, push, PR, always triggered by the user and short.** "Write a PR description in a markdown file" recurs. Commit messages get corrected ("remove such notes", i.e. no Co-Authored-By).
10. **Demo prep.** "Tell me what we changed and what I should show."

## Cross-cutting patterns

- **Work spans days and is interrupted.** "resume"/"continue" about 190 times; "status" often. The median session has 1 typed message. Side questions in the middle of a task ("meanwhile…", "one question…") are constant.
- **Frequent redirection.** "no no", "forget about this", "I meant…". Stages must not fight a change of course.
- **Verification is the user, not agents.** test-runner 7, qa-bug-hunter 6 and code-reviewer 3 uses, versus constant manual run-and-test.
- **The maintainer doesn't use Shipline on the main client project.**
  - In the brown-bg-tracker POC (early MCP version), wireframes were skipped and the answer at QA was "I'll test it myself".
  - The fixed workflows don't fit how work actually flows.
- **Cost.** Mostly Opus at high effort. 901 AskUserQuestion calls, mostly `/plan` interviews.
- **Unknown:** how PR review comments are handled today. There's no trace of it in Claude sessions.

## Implications for the stage library

| Stage | Notes |
|---|---|
| Intake | Jira/GitHub ticket, or a pasted transcript, screenshots, docs or notes. Not ticket-first. |
| Understand | Explore the code; answer "where / why / what breaks". |
| Questions | Post to the tracker, or hand the user a list for a stakeholder. The task can wait days for answers. |
| Share-out doc (optional) | Plain-language summary or options for a non-technical reader. |
| Wireframes (if UI) | Variants, several rounds. |
| Plan → approval | Hard gate. |
| Build | |
| Run & check | Start the dev server, give a step-by-step test plan, the user tests; restart after env changes. |
| Review diff | "Did we change any logic?" |
| QA agent (ask first) | |
| Commit & PR | Branch, PR description, clean commit message. |
| PR follow-up | Watch review comments and address them. The current practice is unknown. |
| Demo notes (optional) | What changed and what to show. |

Principle (agreed in discussion): **few hard gates, kept firm, and everything else guided.** The hard gates are no code before plan approval, no commit before tests run, and the guardrails. Make the right path the easiest path, not the only path. Keep team-level presets or rules so a lead can require stages.
