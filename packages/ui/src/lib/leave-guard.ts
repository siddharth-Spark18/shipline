/**
 * Asks before a view with unsaved changes is left, however that happens (the sidebar, the search, a shortcut, the app's menu,
 * Back). One view at a time registers a guard; app.tsx consults it before it follows an address.
 */
type LeaveGuard = (next: string) => boolean;

let guard: LeaveGuard | null = null;

/** Registers `g`, which returns false to stay (it then asks the user). Returns the function that removes it. */
export function setLeaveGuard(g: LeaveGuard): () => void {
  guard = g;
  return () => {
    if (guard === g) guard = null;
  };
}

/** Whether `next` may be opened now. */
export const mayLeave = (next: string): boolean => guard === null || guard(next);
