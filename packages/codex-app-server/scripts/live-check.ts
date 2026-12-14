/**
 * Performs one real turn against the installed Codex and prints the item types it saw, then proves
 * that a real `codex app-server` ends when its parent is killed outright. No package script or test
 * lane runs it; run it by hand: `bun packages/codex-app-server/scripts/live-check.ts`.
 *
 * The turn runs in a new empty temporary directory under a read-only sandbox, every approval is
 * declined, and the prompt is "Reply with the word ready." The second part starts a helper process
 * (this script with `--helper`) that owns its own client, ends the helper with SIGKILL, and waits
 * for the real binary to end because its input closed. The child's environment is `PATH` and `HOME`
 * only, so it uses the developer's own Codex home and sign-in.
 */
import { spawn } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

import { CodexAppServerClient } from '../src/client.ts';
import type { CodexDiagnostic } from '../src/diagnostics.ts';

const TURN_ABORT_MILLISECONDS = 180_000;
const EXIT_POLL_MILLISECONDS = 100;
// A real server with a request still in flight drains for up to 40 seconds after its input closes.
const EXIT_ABORT_MILLISECONDS = 120_000;

function show(diagnostic: CodexDiagnostic): void {
  // The server logs a great deal to standard error; only what the client skipped is worth printing.
  if (diagnostic.kind !== 'standard-error')
    console.log(`diagnostic: ${JSON.stringify(diagnostic)}`);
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
  const client = await CodexAppServerClient.start({
    cwd: directory,
    onDiagnostic: show,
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
  let stalled = false;
  const abort = setTimeout(() => {
    stalled = true;
    void client.close();
  }, TURN_ABORT_MILLISECONDS);
  try {
    console.log(`server: ${client.server.userAgent} (release ${client.server.version})`);
    const thread = await client.startThread({
      cwd: directory,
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
  } catch (error) {
    if (stalled) {
      throw new Error(
        `No real turn completed within ${TURN_ABORT_MILLISECONDS / 1000} seconds; the client was closed.`,
        { cause: error },
      );
    }
    throw error;
  } finally {
    clearTimeout(abort);
    await client.close();
    rmSync(directory, { recursive: true, force: true });
  }
}

/** The helper: owns a client, reports the binary's pid, and waits to be killed. */
async function helper(): Promise<never> {
  const client = await CodexAppServerClient.start();
  process.stdout.write(`ready ${client.processId}\n`);
  return await new Promise<never>(() => {});
}

async function killedParent(): Promise<void> {
  const child = spawn(process.execPath, [import.meta.filename, '--helper'], {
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
  if (isAlive(codexPid)) {
    throw new Error(`codex app-server pid ${codexPid} outlived its SIGKILLed parent.`);
  }
  console.log(
    `helper ended with SIGKILL; codex app-server pid ${codexPid} exited when its input closed`,
  );
}

if (process.argv.includes('--helper')) {
  await helper();
} else {
  await realTurn();
  await killedParent();
  console.log('live check passed');
}
