/**
 * Performs one real turn against the installed Codex and prints the item types it saw, then proves
 * that a real `codex app-server` ends when its parent is killed outright. No package script or test
 * lane runs it; run it by hand: `bun packages/codex-app-server/scripts/live-check.ts`.
 *
 * The turn runs in a new empty temporary directory under a read-only sandbox, every approval is
 * declined, and the prompt is "Reply with the word ready." The second part starts a helper process
 * (this script with `--helper`) that owns its own client, ends the helper with SIGKILL, and waits
 * for the real binary to end because its input closed.
 */
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

import { CodexAppServerClient } from '../src/client.ts';

const TURN_ABORT_MILLISECONDS = 180_000;
const EXIT_POLL_MILLISECONDS = 100;
// A real server with a request still in flight drains for up to 40 seconds after its input closes.
const EXIT_ABORT_MILLISECONDS = 120_000;

/**
 * A Codex home of its own for the check: an empty configuration, so none of the developer's MCP
 * servers, plugins or hooks can hold a turn up, and a link to the signed-in `auth.json`, so the
 * credentials are shared without being copied. The link stays inside this check's temporary files.
 */
function checkEnvironment(directory: string): Record<string, string> {
  const home = join(directory, 'codex-home');
  mkdirSync(home);
  writeFileSync(join(home, 'config.toml'), '');
  const sourceHome = process.env['CODEX_HOME'] ?? join(homedir(), '.codex');
  symlinkSync(join(sourceHome, 'auth.json'), join(home, 'auth.json'));
  return {
    PATH: process.env['PATH'] ?? '',
    HOME: process.env['HOME'] ?? '',
    CODEX_HOME: home,
  };
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

async function realTurn(): Promise<void> {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), 'codex-live-check-')));
  const declined: string[] = [];
  const workingDirectory = join(directory, 'work');
  mkdirSync(workingDirectory);
  const client = await CodexAppServerClient.start({
    cwd: workingDirectory,
    environment: checkEnvironment(directory),
    approvals: {
      commandExecution: (params) => {
        declined.push(`commandExecution: ${params.command ?? '(no command)'}`);
        return 'decline';
      },
      fileChange: (params) => {
        declined.push(`fileChange: ${params.reason ?? '(no reason)'}`);
        return 'decline';
      },
    },
  });
  const abort = setTimeout(() => void client.close(), TURN_ABORT_MILLISECONDS);
  try {
    console.log(`server: ${client.server.userAgent} (release ${client.server.version})`);
    const thread = await client.startThread({
      cwd: workingDirectory,
      sandbox: 'read-only',
      approvalPolicy: 'on-request',
    });
    console.log(`thread: ${thread.id}`);
    const turn = await thread.startTurn('Reply with the word ready.');
    const itemTypes: string[] = [];
    let reply = '';
    for await (const event of turn) {
      if (event.method === 'item/completed') {
        itemTypes.push(event.params.item.type);
        if (event.params.item.type === 'agentMessage') reply = event.params.item.text;
      }
    }
    const { status } = await turn.result;
    console.log(`item types seen: ${itemTypes.join(', ')}`);
    console.log(`agent reply: ${JSON.stringify(reply)}`);
    console.log(
      `approvals declined: ${declined.length === 0 ? 'none requested' : declined.join('; ')}`,
    );
    console.log(`turn status: ${status}`);
    if (status !== 'completed') throw new Error(`The turn ended ${status}, not completed.`);
  } finally {
    clearTimeout(abort);
    await client.close();
    rmSync(directory, { recursive: true, force: true });
  }
}

/** The helper: owns a client, reports the binary's pid, and waits to be killed. */
async function helper(directory: string): Promise<never> {
  const client = await CodexAppServerClient.start({ environment: checkEnvironment(directory) });
  process.stdout.write(`ready ${client.processId}\n`);
  return await new Promise<never>(() => {});
}

async function killedParent(): Promise<void> {
  const directory = mkdtempSync(join(tmpdir(), 'codex-live-check-helper-'));
  try {
    await killHelperAndWait(directory);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

async function killHelperAndWait(directory: string): Promise<void> {
  const child = spawn(process.execPath, [import.meta.filename, '--helper', directory], {
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  const closed = new Promise<void>((resolve) => child.once('close', () => resolve()));
  const codexPid = await new Promise<number>((resolve, reject) => {
    child.once('error', reject);
    child.once('close', () => reject(new Error('The helper ended before it was ready.')));
    createInterface({ input: child.stdout }).on('line', (line) => {
      const match = /^ready (\d+)$/.exec(line);
      if (match?.[1] !== undefined) resolve(Number(match[1]));
    });
  });
  console.log(`helper started codex app-server as pid ${codexPid}; alive: ${isAlive(codexPid)}`);
  child.kill('SIGKILL');
  await closed;
  const deadline = Date.now() + EXIT_ABORT_MILLISECONDS;
  while (isAlive(codexPid) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, EXIT_POLL_MILLISECONDS));
  }
  if (isAlive(codexPid))
    throw new Error(`codex app-server pid ${codexPid} outlived its SIGKILLed parent.`);
  console.log(
    `helper ended with SIGKILL; codex app-server pid ${codexPid} exited when its input closed`,
  );
}

const helperIndex = process.argv.indexOf('--helper');
if (helperIndex !== -1) {
  await helper(process.argv[helperIndex + 1] ?? '');
} else {
  await realTurn();
  await killedParent();
  console.log('live check passed');
}
