# Design decisions

This folder holds what Shipline is and why it works the way it does, by product area. It replaces about 50 plan
documents and their review reports, written between the pre-1.0 prototypes and 3.1.0. Each area file covers:

- a version timeline;
- how the area works now;
- the key decisions, with their reasons and the alternatives that were rejected;
- what was superseded;
- known limits;
- the plans that were never built ("Ideas, not built").

The original plans are in git history. Each file's **Sources** section names the plans it replaces, so
`git log --all -- docs/plans/<file>` finds any of them.

| Area | What it covers |
|---|---|
| [workflow.md](workflow.md) | Tasks and steps, the standard guided path, plans in the repo, Verify, the teams roadmap and the old workflows |
| [guardrails.md](guardrails.md) | Rails, protected paths, store protection, credential rules, and the trust work. User guide: [../guardrails.md](../guardrails.md) |
| [setup.md](setup.md) | Installing Shipline in a repo, the Setup hub, palettes. User guide: [../configuration.md](../configuration.md) |
| [chat.md](chat.md) | Running Claude from the UI: reliability, permissions, worktree chats, the review panel, phone and mobile, accessibility |
| [review-and-usage.md](review-and-usage.md) | PR follow-up, Live review, the usage explorer, and tracker write-back (not built). User guide: [../usage.md](../usage.md) |
| [cli-and-storage.md](cli-and-storage.md) | The CLI, the `~/.shipline` store, `upgrade` and `uninstall`, multi-repo, publishing, Windows |

## Releases at a glance

| Version | Date | Theme |
|---|---|---|
| 0.x | before 2026-11-06 | Prototypes and teams phases 1–4, never published. The v1 hub was built and removed the same day. |
| 1.0.0 | 2026-11-06 | First public release: the CLI, the store, rails, trust, and the local UI |
| 1.1.0 | 2026-11-09 | Setup polish and the npm README |
| 1.2.0 | 2026-11-12 | Phone access (Tailscale), the mobile layout, Node 22+ |
| 1.3.0 | 2026-11-13 | Setup stepper; the chat's working indicator and docked prompts |
| 2.0.0 | 2026-11-16 | One UI server for every repo; custom workflows |
| 2.1.0 | 2026-11-17 | The `install_packages` rail; the Setup hub and palettes |
| 2.2.0 | 2026-11-20 | Enforcement hotfix, dev-loop fixes, store hygiene |
| 3.0.0 | 2026-11-30 | One standard path replaces workflows; chat redesign, worktree chats, plans in the repo |
| 3.1.0 | 2026-12-11 | Cleanup, PR follow-up, the usage explorer, Live review |
| 4.0.0 | unreleased | The desktop app, with machine setup and no committed files needed. Its plans are still live in `docs/plans/shipline-4-0-0-*.md` until it ships; then they are folded in here. |

There were never 2.3.0, 2.4.0, 3.2.0 or 3.3.0 releases. Plans numbered that way were either built into a later release
or never built. Each area file says which.

## Follow-ups found during the cleanup

Checking the plans against the code turned up these, none of them fixed yet:

- **Out-of-date skill:** `templates/claude/skills/shipline-workflow/SKILL.md` still says every task document lives
  outside the repo. Since 3.0.0, the plan and wireframes go to `docs/plans/` ([workflow.md](workflow.md)).
- **Problems the unbuilt 2.3.0 Setup-safety plan targeted, still present:**
  - Setup drops unsaved edits when its data reloads, and doesn't notice `config.yml` changing on disk.
  - The save dialog hides the server's warnings.
  - Phone-access Revoke has no confirmation.
  - Every project's dot turns red when Claude is signed out ([setup.md](setup.md)).
- **Changelog gaps:**
  - 3.0.0 doesn't mention the chat-reliability work that shipped in it ([chat.md](chat.md)).
  - 2.2.0 still describes the subfolder question that `init` no longer asks ([cli-and-storage.md](cli-and-storage.md)).
- **Rail ids listed twice:** they're kept in both `lib.mjs` `RAIL_IDS` and `setup-schema.mjs`, and the leftover
  `approvals/` handling is unused ([guardrails.md](guardrails.md)).

## Writing new plans

New feature plans still go to `docs/plans/` while they're being built. Once their release ships, fold their lasting
decisions into the matching area file here, and delete the plan and its review.
