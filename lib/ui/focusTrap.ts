/**
 * Keeps Tab inside a modal dialog (VIS-15): focus used to leave the drill panel for the page behind it
 * (40 Tab presses left the dialog 11 times). Pure functions so the wrapping rule is testable without a DOM.
 */
export const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * Where Tab / Shift+Tab should send focus, or null to let the browser move it (focus is somewhere in the
 * middle of the dialog). `active` is the index of the focused control among the dialog's `count` controls,
 * or -1 when focus is outside them (on the page behind, or on the dialog itself).
 */
export function trapTarget(count: number, active: number, shift: boolean): number | null {
  if (count === 0) return null;
  if (active === -1) return shift ? count - 1 : 0;
  if (shift && active === 0) return count - 1;
  if (!shift && active === count - 1) return 0;
  return null;
}

/** Handles a Tab keydown for `dialog`; returns true when it moved focus itself. */
export function trapTab(e: { key: string; shiftKey: boolean; preventDefault: () => void }, dialog: HTMLElement | null): boolean {
  if (e.key !== 'Tab' || !dialog) return false;
  const items = Array.from(dialog.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((el) => el.offsetParent !== null || el === document.activeElement);
  const to = trapTarget(items.length, items.indexOf(document.activeElement as HTMLElement), e.shiftKey);
  if (to === null) return false;
  e.preventDefault();
  items[to]!.focus();
  return true;
}
