import { spawn, type ChildProcess } from 'node:child_process';
import type { Readable, Writable } from 'node:stream';

export interface ExitStatus {
  readonly exitCode: number | null;
  readonly signal: string | null;
}

export interface ServerProcessOptions {
  readonly executable: string;
  /** Everything after the executable, `app-server` included. */
  readonly arguments: readonly string[];
  /** Exactly the child's environment; nothing is inherited. */
  readonly environment: Readonly<Record<string, string>>;
  readonly cwd?: string;
  readonly onStandardError: (text: string) => void;
  /** How long `terminate` waits after SIGTERM before it sends SIGKILL to the group. */
  readonly terminationGraceMilliseconds: number;
}

const STANDARD_ERROR_TAIL_LENGTH = 4096;
const FORWARDED_SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const;

const liveChildren = new Set<ChildProcess>();
const signalHandlers = new Map<NodeJS.Signals, () => void>();

function signalGroup(child: ChildProcess, signal: NodeJS.Signals): void {
  // A child that has closed is gone for good, so its pid may belong to someone else by now.
  if (!liveChildren.has(child)) return;
  sendToGroup(child, signal);
}

function sendToGroup(child: ChildProcess, signal: NodeJS.Signals): void {
  if (child.pid === undefined) return;
  try {
    // The child leads its own process group (`detached`), so a negative pid reaches everything it
    // started. Windows has no process groups; there the child alone is signalled.
    if (process.platform === 'win32') child.kill(signal);
    else process.kill(-child.pid, signal);
  } catch (error) {
    // ESRCH: the group is gone. EPERM: macOS answers so for a group whose leader has exited and
    // not yet been reaped. Either way there is nothing left to signal.
    const { code } = error as NodeJS.ErrnoException;
    if (code !== 'ESRCH' && code !== 'EPERM') throw error;
  }
}

function sweepLiveChildren(): void {
  for (const child of liveChildren) signalGroup(child, 'SIGTERM');
}

function installParentHooks(): void {
  if (signalHandlers.size > 0) return;
  process.on('exit', sweepLiveChildren);
  for (const signal of FORWARDED_SIGNALS) {
    const handler = (): void => {
      try {
        sweepLiveChildren();
      } catch {
        // The parent is ending either way; a child that cannot be signalled ends with its input.
      }
      // Taking a signal over removes its default of ending the process. When this is the only
      // listener, give that default back and raise the signal again, so the parent still ends.
      if (process.listenerCount(signal) === 1) {
        removeParentHooks();
        process.kill(process.pid, signal);
      }
    };
    signalHandlers.set(signal, handler);
    process.on(signal, handler);
  }
}

function removeParentHooks(): void {
  process.off('exit', sweepLiveChildren);
  for (const [signal, handler] of signalHandlers) process.off(signal, handler);
  signalHandlers.clear();
}

/**
 * The `codex app-server` child. It leads its own process group so closing the client ends the
 * whole group, and it is ended when the parent exits or takes SIGTERM, SIGINT or SIGHUP. When the
 * parent is killed outright, nothing can run, and the child ends because its input closes.
 */
export class ServerProcess {
  readonly input: Readable;
  readonly output: Writable;
  /** Settles once the child has ended and its streams have closed. */
  readonly closed: Promise<ExitStatus>;
  readonly #child: ChildProcess;
  readonly #grace: number;
  #standardErrorTail = '';

  private constructor(child: ChildProcess, options: ServerProcessOptions) {
    this.#child = child;
    this.#grace = options.terminationGraceMilliseconds;
    this.input = child.stdout as Readable;
    this.output = child.stdin as Writable;
    child.stderr?.setEncoding('utf8');
    child.stderr?.on('data', (text: string) => {
      this.#standardErrorTail = (this.#standardErrorTail + text).slice(-STANDARD_ERROR_TAIL_LENGTH);
      options.onStandardError(text);
    });
    liveChildren.add(child);
    installParentHooks();
    this.closed = new Promise((resolve) => {
      child.once('close', (exitCode, signal) => {
        liveChildren.delete(child);
        if (liveChildren.size === 0) removeParentHooks();
        resolve({ exitCode, signal });
      });
    });
  }

  get pid(): number | undefined {
    return this.#child.pid;
  }

  get standardErrorTail(): string {
    return this.#standardErrorTail;
  }

  /** Starts the child, rejecting with the spawn error (`ENOENT` for a missing binary). */
  static start(options: ServerProcessOptions): Promise<ServerProcess> {
    return new Promise((resolve, reject) => {
      const child = spawn(options.executable, [...options.arguments], {
        cwd: options.cwd,
        env: { ...options.environment },
        stdio: ['pipe', 'pipe', 'pipe'],
        detached: process.platform !== 'win32',
        windowsHide: true,
      });
      child.once('error', reject);
      child.once('spawn', () => {
        child.off('error', reject);
        // After the spawn, a failed signal or a broken pipe is the connection's to report.
        child.on('error', () => {});
        resolve(new ServerProcess(child, options));
      });
    });
  }

  /** Closes the child's input, asks its group to end, and kills the group if it will not. */
  async terminate(): Promise<ExitStatus> {
    const leaderWasLive = liveChildren.has(this.#child);
    this.#child.stdin?.end();
    signalGroup(this.#child, 'SIGTERM');
    const timer = setTimeout(() => signalGroup(this.#child, 'SIGKILL'), this.#grace);
    try {
      const status = await this.closed;
      // The leader has ended, but a descendant that ignored SIGTERM may still hold the group
      // (a group id is not reused while any member lives). Kill whatever is left; ESRCH means none.
      // A leader that had already ended before this call is not swept: its pid may be someone else's.
      if (leaderWasLive) sendToGroup(this.#child, 'SIGKILL');
      return status;
    } finally {
      clearTimeout(timer);
    }
  }
}
