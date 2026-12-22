import {
  CodexAppServerClient,
  PINNED_CODEX_VERSION,
  type CodexAppServerOptions,
} from '@lostgradient/codex-app-server';
import { mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const INSTALL_PACKAGE = `@openai/codex@${PINNED_CODEX_VERSION}`;

const INSTALL_TIMEOUT_MILLISECONDS = 120_000;

/** Probes a specific binary without invoking any Codex work. */
export async function executableVersion(
  executable: string,
  timeoutMilliseconds = 3000,
): Promise<string | undefined> {
  try {
    const process = Bun.spawn([executable, '--version'], {
      stdout: 'pipe',
      stderr: 'ignore',
      stdin: 'ignore',
      timeout: timeoutMilliseconds,
    });
    const [output, code] = await Promise.all([new Response(process.stdout).text(), process.exited]);
    return code === 0 ? /^codex-cli\s+(\S+)\s*$/u.exec(output)?.[1] : undefined;
  } catch {
    return undefined;
  }
}

/** Install the pinned binary under the host's private Codex directory. */
export async function installPinnedCodex(
  directory: string,
  installDirectory: string,
): Promise<void> {
  const staged = await mkdtemp(join(directory, '.install-'));
  try {
    await writeFile(join(staged, 'package.json'), '{"private":true}\n', { mode: 0o600 });
    const child = Bun.spawn(
      [process.execPath, 'add', '--exact', '--ignore-scripts', INSTALL_PACKAGE],
      {
        cwd: staged,
        stdout: 'ignore',
        stderr: 'ignore',
        stdin: 'ignore',
        timeout: INSTALL_TIMEOUT_MILLISECONDS,
      },
    );
    // A binary's first launch can take longer than a routine probe allows (COR-3175).
    if (
      (await child.exited) !== 0 ||
      (await executableVersion(
        join(staged, 'node_modules', '.bin', 'codex'),
        INSTALL_TIMEOUT_MILLISECONDS,
      )) !== PINNED_CODEX_VERSION
    ) {
      throw new Error('The pinned Codex release could not be installed.');
    }
    await rename(staged, installDirectory);
  } finally {
    await rm(staged, { recursive: true, force: true });
  }
}

/** Start an app-server client with the selected executable and credential. */
export function startCodexClient(
  configuration: CodexAppServerOptions,
): Promise<CodexAppServerClient> {
  return CodexAppServerClient.start(configuration);
}
