# Shipline 4.1.0: one Settings in the desktop app

**Status:** Approved (2026-12-17)
**Release:** the desktop app 4.1.0 (tag `v4.1.0`).
**Build order:** third of the five 4.1.0 plans. It comes after `shipline-4-1-0-app-separation.md`, which removes the
committed-repo and install states that this plan would otherwise have to keep.

## Problem & Goal

The desktop app has two settings areas with different layouts:

- **Settings** (Cmd+,; `packages/ui/src/pages/settings/settings-page.tsx`) is app-wide. It has a left section list with
  General, Accounts & tools, and Shipline rules & config.
- **Setup** (`#/setup/<repoId>`; `packages/ui/src/pages/setup/*`) is per project, a hub of cards with sub-pages and a
  breadcrumb.

Most of what Setup shows is not per project in the app. Guardrails edit the same machine `config.yml` that Settings edits.
Agents & skills are the machine setup. Phone access, Maintenance and Appearance are app-wide. So the same thing sits in
two places that look different.

**Goal:** the desktop app has one Settings page with one layout. The app-wide sections come first, then a **Project**
group for the few settings that really belong to one project. The Setup hub isn't used in the app.

**Success:**
- Every setting the app has today is reachable from Settings, and nothing is in two places.
- Every link that led to Setup in the app opens the right Settings section.
- The CLI's browser UI (`shipline ui`) still shows today's Setup pages, and its server tests pass.

## Scope

**In (desktop app only, `isDesktop()`):**
- The new Settings section list.
- Moving the Setup content into it.
- Redirecting every Setup link and route.
- Hiding the Setup hub.

**Out:**
- Any change to the CLI's browser UI. It keeps Setup as it is.
- Server API changes. The same routes are used.
- New settings.
- A workflow editor; "modify the workflow" is a later release.
- The Overview/Usage pages.

## The new Settings (desktop)

A left section list, the existing 220px column on wide windows and a horizontal strip when narrow, in this order:

| Section | Id (hash) | Content (existing components) |
|---|---|---|
| General | `general` | `AppearanceCard`, Notifications, Open at login: unchanged. |
| Accounts & tools | `accounts` | `AccountsList`: unchanged. |
| Workflow | `workflow` | Today's "Shipline rules & config" (the rules.md and config.yml tabs, review-diff save), with the **Guardrails** editor added as a third tab, "Guardrails". It is the same machine `config.yml`, so it saves through the same machine-settings diff. |
| Agents & skills | `agents` | `AgentsSkills` in its machine (read-only) form, without the per-repo alert. |
| Phone access | `phone` | `PhoneAccess` (already app-wide). |
| Maintenance | `maintenance` | `MaintenancePage` without the per-project terminal toggle: Worktrees, Projects, This machine. |
| *Project* (group heading) | | A project picker (the existing `ProjectPicker`, the app's projects), then three sections for the picked project: |
| · Commands | `project/<repoId>/commands` | `MachineCommandsCard` (test, lint, build, dev; the dev command saved by the Preview card shows here). |
| · Allowed commands | `project/<repoId>/allowed` | `AllowedCommands` (the repo's `.claude/settings.local.json` rules). |
| · Terminal access | `project/<repoId>/terminal` | `TerminalToggle` (Claude Code in a terminal in this repo uses the app's workflow). |

- **Route:** `SETTINGS_SECTIONS` in `packages/ui/src/lib/routes.ts` becomes `general | accounts | workflow | agents | phone |
  maintenance`. A project route `#/settings/project/<repoId>/<commands|allowed|terminal>` is added.
  - The old id `shipline` maps to `workflow`.
  - A bare `#/settings/project/<repoId>` opens Commands.
  - An unknown repo id opens Commands of the last-used project, or the first project. With no projects, the Project
    group shows "Open a folder to see its settings" and an Open Folder button.
- **The picker:** picking a project keeps the current project sub-section. The last-used project is remembered,
  as the last-used section is today (localStorage `shipline:settings-section`, plus `shipline:settings-project`).
- **Unsaved changes:** the existing "Discard changes?" guard covers the Workflow section, including the new Guardrails
  tab, and the Commands section.
- **"Tailor with Claude"** (today on the Setup hub) moves to the Workflow section's header as a button. It starts a chat
  with `/shipline:shipline-setup` in the last-used project, or asks to open a folder when there is none.
- **Appearance** shows only in General. It is removed from the Setup hub in the app; the CLI keeps it.

## Redirects in the desktop app

Every way into Setup in the app goes to Settings instead, through one function, `settingsTargetFor(repoId, sub)`, in
`packages/ui/src/lib/routes.ts`:

| From (today) | To |
|---|---|
| `#/setup/<id>` (hub) | `#/settings/project/<id>/commands` |
| `#/setup/<id>/config` | `#/settings/project/<id>/commands` |
| `#/setup/<id>/allowed` | `#/settings/project/<id>/allowed` |
| `#/setup/<id>/guardrails` | `#/settings/workflow` (Guardrails tab) |
| `#/setup/<id>/agents` | `#/settings/agents` |
| `#/setup/<id>/phone` | `#/settings/phone` |
| `#/setup/<id>/maintenance` | `#/settings/maintenance` |
| Legacy `#setup` / `#/r/<id>/setup` | as above |

- **Callers that build Setup links:**
  - Overview's "Setup" button becomes "Settings", with the project's Commands.
  - The chat's project line, and its title, becomes "Open settings for <name>".
  - Preview's "Open Setup" becomes "Open settings", with Commands, and "Set a dev command in Setup" becomes "Set a dev
    command in Settings".
  - The rule toast's "View" goes to Allowed commands.
  - The `config-form.tsx` link to `#/settings` goes to Workflow.

  Each of these calls the helper, which returns the Setup hash outside the app.
- **Project states:** a project whose state isn't ok (the `StateCard` cases, for example the folder is gone) shows that
  `StateCard` in place of the Project sections. After the separation plan, the app has no install state, so the install
  wizard is never reached from Settings.
- **Sidebar:** unchanged. The desktop sidebar already shows only "Settings".

## Files to Touch

- `packages/ui/src/lib/routes.ts`: modify. New section ids, the project route, `shipline` → `workflow`, and
  `settingsTargetFor`.
- `packages/ui/src/app.tsx`: modify.
  - Redirect setup routes to Settings in the app (in `redirectFor`).
  - Render the project sections.
  - Header titles.
  - `onSetup` / `onOpenProject` use the helper.
- `packages/ui/src/pages/settings/settings-page.tsx`: modify. The new section list and Project group with picker, the
  Guardrails tab in Workflow, Tailor with Claude, and the remembered project.
- `packages/ui/src/pages/settings/project-settings.tsx`: create. The Project group: picker, Commands, Allowed commands,
  Terminal access, and the StateCard when the project isn't ok.
- `packages/ui/src/pages/setup/guardrails-section.tsx`: modify. Usable inside Settings, saving through the machine
  settings diff. No change for the CLI.
- `packages/ui/src/pages/setup/agents-skills.tsx`: modify. A form without the per-repo alert, for Settings.
- `packages/ui/src/pages/setup/maintenance-page.tsx`: modify. The terminal toggle is optional, left out in Settings.
- `packages/ui/src/pages/setup/machine-setup.tsx`: modify. `MachineCommandsCard` and `TerminalToggle` usable on their own.
- `packages/ui/src/pages/setup/config-form.tsx`: modify. The Workflow link.
- `packages/ui/src/pages/overview/overview-page.tsx`: modify. Button label and target.
- `packages/ui/src/pages/chat/chat-top-bar.tsx`: modify. Label and target.
- `packages/ui/src/components/preview-pane.tsx`: modify. Labels and target.
- `packages/ui/src/lib/rule-toast.tsx`: modify. Target.
- `packages/desktop/scripts/smoke.mjs`: modify. Open `#/setup/<id>` and check it lands on Settings > Project > Commands.

## Edge cases

- **A project removed while its section is open:** the Project group shows the next project, or the empty state.
- **Two windows:** not applicable (the app has one window).
- **A phone** (the paired-phone view) is not the desktop app. It keeps today's Setup and mobile tab.
- **Saving Guardrails** while the Workflow config tab has unsaved edits: both edit the same file. One draft holds
  both tabs, and the Save button saves them together through one review-diff dialog.

## Constraints

- **The CLI's browser UI keeps today's Setup.** Every change is behind `isDesktop()`, or is a component prop that defaults
  to today's behaviour.
- **No server or API changes.** `cli/test/ui/setup.test.mjs` and `machine-routes.test.mjs` pass unchanged.

## Verification

- **Automated:** `pnpm test:cli` unchanged and passing, the UI `tsc`, `pnpm format:check`, and the extended desktop smoke
  test. The UI has no unit tests.
- **Manual, in the app:**
  - Open each section.
  - Pick another project.
  - Edit rules, config and guardrails, and save once.
  - Every old Setup link (Overview, chat project line, Preview, rule toast) lands on the right section.
  - Cmd+, opens the last-used section.
- **Manual, in `shipline ui` (browser):** the Setup hub and its pages work as before.

## Open Questions

- None. The name "Workflow" was approved with the plan.
