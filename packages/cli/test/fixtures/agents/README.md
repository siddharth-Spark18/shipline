NOT REAL CAPTURES. Hand-made stand-ins in the shape Claude Code 2.1.347 writes for a session's agents, used by
`test/ui/agents.test.mjs`:

- `session.jsonl`: the parent session (`<projects>/<project>/<session id>.jsonl`).
- `subagents/agent-<id>.jsonl` and `.meta.json`: `<projects>/<project>/<session id>/subagents/`. Each transcript starts
  with a `fixture-note` line (an unknown line type, skipped by the reader) and each meta has a `_fixture` field.
  - `afin01`: finished; a 40-line result, a malformed line, text and tool steps.
  - `afail01`: finished, its last tool result is an error (state failed).
  - `arun01`: not finished, foreground (running while the chat's process lives, stopped after).
  - `abg01`: not finished, background, with a nested agent call (spawn depth 2 is a tool step) and a long input.
