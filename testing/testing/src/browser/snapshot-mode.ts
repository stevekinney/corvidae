/// <reference lib="dom" />
export function isSnapshotMode(search: URLSearchParams): boolean {
  return search.get('snapshot') === '1';
}

export const SNAPSHOT_MODE_CSS = `
[data-snapshot-mode] *:not([data-preserve-motion]):not([data-preserve-motion] *) {
  animation-duration: 0s !important;
  animation-delay: 0s !important;
  transition-duration: 0s !important;
  transition-delay: 0s !important;
  content-visibility: visible !important;
}
/* Cinder scrolls a page smoothly once something in it has focus. A press that lands while the page is
   still on its way to a field just filled goes down on one element and up on another: no click. */
[data-snapshot-mode] {
  caret-color: transparent !important;
  scroll-behavior: auto !important;
}
`.trim();

export function applySnapshotMode(active: boolean): void {
  document.documentElement.toggleAttribute('data-snapshot-mode', active);
  if (!active) return;
  const style = document.createElement('style');
  style.id = 'cinder-snapshot-mode';
  style.textContent = SNAPSHOT_MODE_CSS;
  document.head.append(style);
}
