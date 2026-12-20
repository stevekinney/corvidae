/**
 * Byte programs a scripted session replays. Each is plain text with escape sequences, so a reader
 * can see exactly what the engine is asked to render. Nothing here is random or clock-dependent.
 */

const ESC = '\u001b';
const CSI = `${ESC}[`;

/** A short, colored shell transcript that ends at an empty prompt with the cursor visible. */
export const TRANSCRIPT = [
  `${CSI}1;32mdeveloper@corvidae${CSI}0m:${CSI}1;34m~/terminal${CSI}0m$ bun run build`,
  `resolving workspace`,
  `${CSI}32m✓${CSI}0m compiled 12 modules`,
  `${CSI}33m!${CSI}0m 1 warning: unused export`,
  `${CSI}31m✗${CSI}0m 0 errors`,
  `${CSI}1;32mdeveloper@corvidae${CSI}0m:${CSI}1;34m~/terminal${CSI}0m$ `,
].join('\r\n');

/** Output a read-only observer sees: the same transcript without a live prompt. */
export const READ_ONLY_TRANSCRIPT = [
  `${CSI}1;32mdeveloper@corvidae${CSI}0m:${CSI}1;34m~/terminal${CSI}0m$ bun test`,
  `${CSI}32m✓${CSI}0m 42 passed`,
  `ran in 1.2 s`,
].join('\r\n');

export const EXITED_TRANSCRIPT = [
  `$ bun run deploy`,
  `${CSI}32m✓${CSI}0m deploy finished`,
  `exit status 0`,
].join('\r\n');

export const FAILED_TRANSCRIPT = [
  `$ bun run start`,
  `${CSI}31merror:${CSI}0m the process lost its session`,
].join('\r\n');

export const BRACKETED_PASTE_ON = `${CSI}?2004h`;

/** Mouse tracking with the SGR encoding, which is what a modern full-screen program asks for. */
export const MOUSE_TRACKING_SGR = `${CSI}?1000h${CSI}?1006h`;

/**
 * Numbered lines padded to a fixed width, so a modest number of rows holds more than the 64 KiB
 * snapshot bound without the engine parsing and painting thousands of rows.
 */
export function wideLines(count: number, width = 64): string {
  return Array.from({ length: count }, (_, index) => `line ${index + 1} `.padEnd(width, '.')).join(
    '\r\n',
  );
}
