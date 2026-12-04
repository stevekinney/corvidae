/**
 * The Playwright reporter of a design-review capture (COR-3015). It journals, as they happen, the
 * cases a run selected and how each ended, into `cases-<scheme>.jsonl` beside the screenshots, so a
 * run whose host dies still says which cases passed, failed and never started.
 *
 * A failure that reads as a lost connection counts as infrastructure only when the host it names no
 * longer accepts one; a lost browser counts at once. Either one stops the run: the remaining cases
 * would only fail the same way, and `design-review-capture.ts --resume` runs them on a fresh host.
 */
import { appendFileSync } from 'node:fs';
import { createConnection } from 'node:net';
import { join, relative } from 'node:path';

import {
  designReviewCaptureDirectory,
  designReviewColorScheme,
  endToEndPort,
} from './environment-configuration.ts';

/** The parts of Playwright's reporter API this reporter reads. */
interface ReportedTest {
  readonly id: string;
  titlePath(): string[];
  readonly location: { readonly file: string };
  /** `failed` for a `test.fail` case, whose failure is what passes. */
  readonly expectedStatus?: ReportedResult['status'];
}
interface ReportedResult {
  readonly status: 'passed' | 'failed' | 'timedOut' | 'skipped' | 'interrupted';
  readonly error?: { readonly message?: string } | undefined;
}

const LOST_CONNECTION =
  /ERR_CONNECTION_REFUSED|ECONNREFUSED|ERR_CONNECTION_RESET|ERR_EMPTY_RESPONSE|ERR_SOCKET_NOT_CONNECTED|socket hang up/u;
const LOST_BROWSER =
  /browserType\.launch|Browser closed unexpectedly|browser has disconnected|Target crashed/u;
const LOCAL_PORT = /(?:localhost|127\.0\.0\.1|\[::1\]):(\d{2,5})/u;
/** Playwright's own report of a host that exited, or never answered, before any test. */
const HOST_NEVER_STARTED = /config\.webServer/u;

/** A title path is useful in diagnostics, but is never an accounting key. */
const displayTitle = (titlePath: readonly string[]): string => titlePath.join(' › ');

/** Whether anything accepts a connection on `port` of this machine. */
function accepts(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = createConnection({ port, host: 'localhost' });
    const answer = (open: boolean) => {
      socket.destroy();
      resolve(open);
    };
    socket.once('connect', () => answer(true));
    socket.once('error', () => answer(false));
  });
}

export interface CaseReporterDependencies {
  readonly journal?: string | undefined;
  readonly accepts?: (port: number) => Promise<boolean>;
  /** Stops the run; Playwright ends it cleanly on an interrupt. */
  readonly stop?: () => void;
}

export default class DesignReviewCaseReporter {
  private readonly journal: string | undefined;
  private readonly accepts: (port: number) => Promise<boolean>;
  private readonly stop: () => void;
  private rootDirectory = '';
  private lost = false;
  private readonly pending: Promise<void>[] = [];

  constructor(_options?: unknown, dependencies: CaseReporterDependencies = {}) {
    const directory = designReviewCaptureDirectory();
    this.journal =
      dependencies.journal ??
      (directory === undefined
        ? undefined
        : join(directory, `cases-${designReviewColorScheme() ?? 'light'}.jsonl`));
    this.accepts = dependencies.accepts ?? accepts;
    this.stop = dependencies.stop ?? (() => void process.kill(process.pid, 'SIGINT'));
  }

  printsToStdio(): boolean {
    return false;
  }

  private write(entry: Record<string, unknown>): void {
    if (this.journal !== undefined) appendFileSync(this.journal, `${JSON.stringify(entry)}\n`);
  }

  private title(test: ReportedTest): string {
    // The reporter's path starts with the root suite and the project, which TestInfo leaves out.
    return displayTitle(test.titlePath().slice(3));
  }

  onBegin(config: { readonly rootDir: string }, suite: { allTests(): ReportedTest[] }): void {
    this.rootDirectory = config.rootDir;
    this.write({
      event: 'begin',
      cases: suite.allTests().map((test) => ({
        id: test.id,
        title: this.title(test),
        file: relative(this.rootDirectory, test.location.file),
      })),
    });
  }

  onTestEnd(test: ReportedTest, result: ReportedResult): void {
    const title = this.title(test);
    if (result.status === 'failed' && test.expectedStatus === 'failed') {
      this.write({ event: 'end', id: test.id, outcome: 'passed' });
      return;
    }
    // A case skipped without declaring it never ran: an earlier failure of a serial file, or a
    // lost host, took it. Only a declared skip is a finished case.
    if (result.status === 'skipped' && test.expectedStatus !== 'skipped') {
      this.write({ event: 'end', id: test.id, outcome: 'unstarted' });
      return;
    }
    this.pending.push(this.settle(test.id, title, result));
  }

  private async settle(id: string, title: string, result: ReportedResult): Promise<void> {
    if (result.status !== 'failed' && result.status !== 'timedOut') {
      this.write({ event: 'end', id, outcome: result.status });
      return;
    }
    const message = result.error?.message ?? '';
    const kind = LOST_BROWSER.test(message)
      ? 'browser'
      : LOST_CONNECTION.test(message) &&
          (this.lost ||
            !(await this.accepts(Number(LOCAL_PORT.exec(message)?.[1] ?? endToEndPort()))))
        ? 'host'
        : undefined;
    if (kind === undefined) {
      this.write({ event: 'end', id, outcome: 'failed' });
      return;
    }
    this.write({ event: 'end', id, outcome: 'infrastructure' });
    this.lose(kind, message, id, title);
  }

  /** Records the first infrastructure failure and stops the run once. */
  private lose(
    kind: 'host' | 'browser' | 'startup',
    message: string,
    id?: string,
    title?: string,
  ): void {
    if (this.lost) return;
    this.lost = true;
    this.write({
      event: 'infrastructure',
      kind,
      ...(id === undefined ? {} : { id }),
      ...(title === undefined ? {} : { title }),
      message: message.split('\n', 1)[0],
    });
    this.stop();
  }

  /**
   * A failure outside any test. Playwright begins with an empty list before it starts the web
   * server, so a host that never started is told apart by what Playwright says of it.
   */
  onError(error: { readonly message?: string }): void {
    const message = error.message ?? '';
    if (HOST_NEVER_STARTED.test(message)) this.lose('startup', message);
  }

  async onEnd(): Promise<void> {
    await Promise.all(this.pending);
  }
}
