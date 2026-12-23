/**
 * Sends the browser to a sign-in page without putting its address anywhere another process or a log
 * can read it. The authorization URL can carry an ID token that names the account, so it is written
 * to an owner-only file in the installation, and only that file's path is handed to the opener.
 */
import { closeSync, openSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { CommandFailure } from './failure.ts';

const redirectFileName = 'sign-in-redirect.html';

/** Removes what an attempt, or a process that died during one, left. */
export function removeRedirectPage(home: string): void {
  rmSync(join(home, redirectFileName), { force: true });
}

export function writeRedirectPage(home: string, url: string): string {
  const path = join(home, redirectFileName);
  removeRedirectPage(home);
  const address = url.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;');
  const descriptor = openSync(path, 'wx', 0o600);
  try {
    writeFileSync(
      descriptor,
      `<!doctype html><meta charset="utf-8"><meta http-equiv="refresh" content="0;url=${address}"><title>Sign in</title>\n`,
    );
  } finally {
    closeSync(descriptor);
  }
  return path;
}

/** Opens a local file with the desktop's own opener. */
export async function openPage(path: string, platform: string): Promise<void> {
  const opener = platform === 'darwin' ? 'open' : 'xdg-open';
  let exitCode: number;
  try {
    const child = Bun.spawn([opener, path], {
      stdin: 'ignore',
      stdout: 'ignore',
      stderr: 'ignore',
    });
    // An opener can live as long as the browser; the command does not wait for it to exit.
    child.unref();
    exitCode = await child.exited;
  } catch {
    exitCode = -1;
  }
  if (exitCode !== 0) throw new CommandFailure(`Could not open a browser with ${opener}.`);
}
