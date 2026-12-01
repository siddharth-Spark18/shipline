import type { StepStatus, TaskStep } from '@/lib/types';

/** The nine steps of the standard path, in order (the ids `stage.mjs step` takes). */
export const STEP_IDS = [
  'understand',
  'explore',
  'plan',
  'build',
  'test',
  'verify',
  'review',
  'pr',
  'followup',
] as const;

export const STATUS_LABEL: Record<StepStatus, string> = {
  pending: 'Pending',
  current: 'Current',
  done: 'Done',
  skipped: 'Skipped',
};

/** The step a task is at, or undefined when it is complete (or has no steps). */
export function currentStep(steps: readonly TaskStep[] | null | undefined): TaskStep | undefined {
  return steps?.find((s) => s.status === 'current');
}

/** "3 of 9 steps done": done and skipped steps count as behind the task. */
export function stepProgress(steps: readonly { status: StepStatus }[]): string {
  const behind = steps.filter((s) => s.status === 'done' || s.status === 'skipped').length;
  return `${behind} of ${steps.length} steps`;
}

/** "Plan approved by you" and "Commit approved", or the "Not yet" the developer answered, or nothing before the question. */
export function answerText(
  kind: 'plan' | 'commit',
  answer: { answer: string } | undefined,
): { label: string; value: string } {
  const label = kind === 'plan' ? 'Plan approved by you' : 'Commit approved';
  if (!answer) return { label, value: 'Not asked yet' };
  const yes = kind === 'plan' ? 'Approve' : 'Yes, commit and raise the PR';
  return { label, value: answer.answer === yes ? 'Yes' : 'Not yet' };
}
