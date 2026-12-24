// What the app calls each of Shipline's agents on the server (Live review's transcript). The same labels as AGENT_LABELS in
// packages/ui/src/lib/flow.ts; a test keeps the two equal. Node 20+, no dependencies.
export const AGENT_LABELS = {
  planner: 'Planner',
  builder: 'Builder',
  'qa-bug-hunter': 'QA tester',
  reviewer: 'Reviewer',
  'plan-reviewer': 'Plan reviewer',
  'security-reviewer': 'Security reviewer',
  researcher: 'Researcher',
  debugger: 'Debugger',
  'wireframe-proposer': 'Wireframes',
  'docs-writer': 'Docs writer',
};

// The name shown for an agent type from the usage data: `main` is the main chat, `shipline:<name>` gets Shipline's label, a bare
// name is the user's own agent and stays as it is (so their own `qa-bug-hunter` isn't taken for Shipline's).
export function agentName(type) {
  const t = String(type ?? '');
  if (t === 'main') return 'Main chat';
  if (t.startsWith('shipline:')) return AGENT_LABELS[t.slice(9)] ?? t.slice(9);
  return t;
}
