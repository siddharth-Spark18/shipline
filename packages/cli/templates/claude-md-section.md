<!-- shipline:start -->
## Shipline standard path

This repo uses Shipline: every task follows one standard path, each step scaled to the size of the task. By default the steps are understand, plan, build, verify, commit & PR and PR follow-up; the steps of your task are the ones `stage.mjs` prints. Config lives in `.shipline/` (config.yml); the per-step rules are in `.claude/skills/shipline-workflow/rules.md`; task documents and progress are stored outside the repo, in the task folder that `stage.mjs` prints (under `~/.shipline`).

- For any request to build, fix or change something, use the `shipline-workflow` skill: start the task with `node .shipline/bin/stage.mjs start`, work step by step and record progress with `stage.mjs step <id>`. Skip a step only when you say why (`step <id> --skip "<reason>"`). A small change still goes through the path: state a one-line plan instead of asking for approval.
- Always ask the developer "Ready to commit and raise the PR?" (the question `stage.mjs` prints, word for word) before committing.
- If a hook denies a tool call or asks for permission, it is a guardrail: tell the developer what you wanted to do; never work around it. Never edit progress files in the task store.
- Inside a Shipline task, its steps, agents and questions take precedence over any personal agent routing or workflow (for example from `~/.claude`). Personal rules that don't conflict, such as security or style rules, still apply. Outside a task, use your personal setup as usual.
- Quick questions and chatter are not tasks.
- Customize with `/shipline-setup` or the Shipline desktop app's Settings. The hooks need Node 18+.
<!-- shipline:end -->
