import { sleep } from '../runtime/portable.ts';
import { normalizeWorkerJsonValue, resolveActivityTable } from './activity-table.ts';
import {
  AttemptControllerTable,
  cancellationErrorMessage,
  DEFAULT_CANCELLED_TASK_ERROR,
} from './attempt-controllers.ts';
import {
  buildComposedInterceptor,
  executeWithInterceptors,
  type ComposedInterceptor,
} from './execute-with-interceptors.ts';
import type { InternalLongPollWorkerOptions, LongPollWorkerOptions } from './long-poll-options.ts';
import { requestWorkerSession } from './long-poll-registration.ts';
import {
  DEFAULT_RESULT_RETRY_BASE_DELAY_MS,
  DEFAULT_RESULT_RETRY_MAX_DELAY_MS,
  LongPollResultDelivery,
} from './long-poll-result-delivery.ts';
import {
  isSessionGone,
  LongPollRun,
  renewSession,
  type SessionState,
  type WorkerSession,
} from './long-poll-session.ts';
import type { RemoteWorkerActivityFunction } from './workflow-activity-binding.ts';

const WORKER_SESSION_CREDENTIAL_HEADER = 'Weft-Worker-Session-Token';

type PolledTask = {
  operationId: string;
  activityName: string;
  input: unknown;
  attempt?: number;
  headers?: Record<string, string>;
  workerId?: string;
  workflowExecutionToken?: string;
  workflowRevision?: string;
  attemptToken: string;
  visibilityTimeout?: number;
  lastHeartbeatDetails?: unknown;
};

const DEFAULT_CONCURRENCY = 10;
const DEFAULT_QUEUE = 'default';
const DEFAULT_POLL_TIMEOUT = 30_000;
const DEFAULT_HEARTBEAT_INTERVAL_MS = 10_000;
const DEFAULT_DISCONNECT_TIMEOUT_MS = 30_000;
/** Well inside the server's session lease, so several renewals can fail before it lapses. */
const DEFAULT_SESSION_KEEP_ALIVE_INTERVAL_MS = 15_000;

function resolveLongPollWorkerOptions(options: InternalLongPollWorkerOptions): {
  options: InternalLongPollWorkerOptions;
  activities: Record<string, RemoteWorkerActivityFunction>;
} {
  return {
    options: {
      ...options,
      concurrency: options.concurrency ?? DEFAULT_CONCURRENCY,
      queue: options.queue ?? DEFAULT_QUEUE,
      pollTimeout: options.pollTimeout ?? DEFAULT_POLL_TIMEOUT,
      heartbeatIntervalMs: options.heartbeatIntervalMs ?? DEFAULT_HEARTBEAT_INTERVAL_MS,
      disconnectTimeoutMs: options.disconnectTimeoutMs ?? DEFAULT_DISCONNECT_TIMEOUT_MS,
    },
    activities: resolveActivityTable(options),
  };
}

export class LongPollWorker implements Disposable {
  #options: InternalLongPollWorkerOptions;
  #activities: Record<string, RemoteWorkerActivityFunction>;
  /** The current `start()` or `connect()`, or `null` while stopped. */
  #run: LongPollRun | null;
  #inFlight: number;
  #composedInterceptor: ComposedInterceptor | null;
  #taskAbortControllers: AttemptControllerTable;
  #delivery: LongPollResultDelivery | null;
  #stopping: Promise<{ unacknowledgedResults: number }> | null;

  constructor(options: LongPollWorkerOptions) {
    const resolved = resolveLongPollWorkerOptions(options);
    this.#options = resolved.options;
    this.#activities = resolved.activities;
    this.#run = null;
    this.#inFlight = 0;
    this.#composedInterceptor = buildComposedInterceptor(options.interceptors);
    this.#taskAbortControllers = new AttemptControllerTable();
    this.#delivery = null;
    this.#stopping = null;
  }

  /**
   * Start polling without waiting for the registration. A registration that fails for the moment
   * is tried again until {@link stop}; one the server refuses for good stops the worker. Use
   * {@link connect} to learn whether the server accepted this worker.
   */
  start(): void {
    if (this.#run !== null) {
      this.#run.retries = true;
      return;
    }

    void this.#drive(this.#beginRun(true));
  }

  /**
   * Resolves once the server holds a session for this worker, registering it if need be. Rejects
   * when the server refuses it, answers it wrongly, or cannot be reached, and when {@link stop}
   * is called first. Unless {@link start} was called or an earlier registration succeeded, a
   * rejection leaves the worker stopped.
   */
  connect(): Promise<void> {
    const run = this.#run;
    if (run === null) {
      const started = this.#beginRun(false);
      const registration = started.nextRegistration();
      void this.#drive(started);
      return registration;
    }
    return run.session === null ? run.nextRegistration() : this.#confirm(run, run.session);
  }

  #beginRun(retries: boolean): LongPollRun {
    const run = new LongPollRun(retries);
    this.#run = run;
    return run;
  }

  /** A held session can have gone without the worker having noticed, so ask the server. */
  async #confirm(run: LongPollRun, session: WorkerSession): Promise<void> {
    const state = await this.#renew(session);
    // stop() leaves the session in place while it drains, so nothing below may rest on that.
    run.assertActive();
    // A poll can report the session gone first, which abandons this request: its answer is moot.
    if (run.session === session) {
      if (state === 'held') return;
      if (state !== 'gone') {
        throw new Error(`LongPollWorker could not confirm its session: ${state.unknown}`);
      }
      run.lose(session);
    }
    if (run.session === null) await run.nextRegistration();
  }

  stop(): Promise<{ unacknowledgedResults: number }> {
    const run = this.#run;
    if (run === null) {
      return (
        this.#stopping ?? Promise.resolve({ unacknowledgedResults: this.unacknowledgedResultCount })
      );
    }
    this.#run = null;
    run.end();
    this.#abortAllTasks();
    this.#stopping = this.#drain(run);
    return this.#stopping;
  }

  /** Wait for a stopped run's activities, then give up its session. */
  async #drain(run: LongPollRun): Promise<{ unacknowledgedResults: number }> {
    const deadline =
      Date.now() + (this.#options.disconnectTimeoutMs ?? DEFAULT_DISCONNECT_TIMEOUT_MS);
    while (run.inFlight > 0 && Date.now() < deadline) {
      // Not the abort-aware pause: the run is already aborted, so that would not wait.
      await sleep(50);
    }
    if (run.inFlight > 0) {
      console.warn(
        `[weft] LongPollWorker stop() timed out with ${String(run.inFlight)} activities still in-flight — a non-cooperative activity may be ignoring its AbortSignal`,
      );
    }

    // A worker restarted meanwhile is using the same delivery.
    if (this.#run === null) this.#delivery?.suspend();
    await this.#unregisterSession(run.session);
    const unacknowledgedResults = this.#delivery?.unacknowledgedCount ?? 0;
    if (unacknowledgedResults > 0) {
      console.warn(
        `[weft] LongPollWorker stopped with ${String(unacknowledgedResults)} result(s) still unacknowledged; they will resend on the next start()`,
      );
    }
    return { unacknowledgedResults };
  }

  get inFlight(): number {
    return this.#inFlight;
  }

  get running(): boolean {
    return this.#run !== null;
  }

  get ready(): boolean {
    return this.#run !== null && this.#run.session !== null;
  }

  get unacknowledgedResultCount(): number {
    return this.#delivery?.unacknowledgedCount ?? 0;
  }

  [Symbol.dispose](): void {
    const run = this.#run;
    this.#run = null;
    run?.end();
    this.#abortAllTasks();
    this.#delivery?.dispose();
    void this.#unregisterSession(run?.session ?? null);
  }

  #abortAllTasks(): void {
    this.#taskAbortControllers.abortAll();
  }

  #buildRegisterUrl(): string {
    return `${this.#options.serverUrl}/api/v1/worker-sessions`;
  }

  #buildSessionUrl(session: WorkerSession, resource?: 'tasks' | 'results' | 'heartbeat'): string {
    const url = `${this.#buildRegisterUrl()}/${encodeURIComponent(session.id)}`;
    return resource === undefined ? url : `${url}/${resource}`;
  }

  #buildPollUrl(session: WorkerSession): string {
    const params = new URLSearchParams();
    params.set('timeout', String(this.#options.pollTimeout ?? DEFAULT_POLL_TIMEOUT));
    return `${this.#buildSessionUrl(session, 'tasks')}?${params.toString()}`;
  }

  #sessionHeaders(session: WorkerSession): Record<string, string> {
    return { ...this.#options.headers, [WORKER_SESSION_CREDENTIAL_HEADER]: session.token };
  }

  /** Point delivery at this session, keeping every result not yet acknowledged. */
  #configureDelivery(session: WorkerSession): LongPollResultDelivery {
    const resultUrl = this.#buildSessionUrl(session, 'results');
    const headers = this.#sessionHeaders(session);
    if (this.#delivery !== null) {
      this.#delivery.updateResultUrl(resultUrl);
      this.#delivery.updateHeaders(headers);
      return this.#delivery;
    }
    this.#delivery = new LongPollResultDelivery({
      resultUrl,
      headers,
      retryBaseDelayMs: this.#options.resultRetryBaseDelayMs ?? DEFAULT_RESULT_RETRY_BASE_DELAY_MS,
      retryMaxDelayMs: this.#options.resultRetryMaxDelayMs ?? DEFAULT_RESULT_RETRY_MAX_DELAY_MS,
    });
    return this.#delivery;
  }

  /** Ask for this run's next session, and settle whoever is waiting on the answer. */
  async #register(run: LongPollRun): Promise<void> {
    const { signal } = run.controller;
    const answer = await requestWorkerSession(this.#buildRegisterUrl(), this.#options, signal);
    // A late answer to a registration that stop() abandoned must not report ready.
    if (signal.aborted) return;
    if ('refusal' in answer) {
      const retry = run.retries && !answer.permanent;
      run.refuse(answer.refusal);
      if (retry) await this.#pause(run, 1000);
      else this.#stopRefused(run, answer.refusal);
      return;
    }
    const session = {
      id: answer.sessionId,
      token: answer.sessionToken,
      lost: new AbortController(),
    };
    const delivery = this.#configureDelivery(session);
    this.#keepAlive(run, session);
    run.accept(session);
    delivery.flush();
  }

  #stopRefused(run: LongPollRun, refusal: string): void {
    // A connect() that was never accepted has its caller to tell; anyone else only has the log.
    if (run.retries) {
      console.warn(`[weft] LongPollWorker stopped: registration refused: ${refusal}`);
    }
    void this.stop();
  }

  #renew(session: WorkerSession): Promise<SessionState> {
    return renewSession(
      this.#buildSessionUrl(session, 'heartbeat'),
      this.#sessionHeaders(session),
      session.lost.signal,
    );
  }

  /**
   * Renew the lease for as long as the session is held. A worker with no free slot does not poll,
   * and an activity's own heartbeats do not renew the lease.
   */
  #keepAlive(run: LongPollRun, session: WorkerSession): void {
    const timer = setInterval(
      () => void this.#renewOrLose(run, session),
      this.#options.sessionKeepAliveIntervalMs ?? DEFAULT_SESSION_KEEP_ALIVE_INTERVAL_MS,
    );
    session.lost.signal.addEventListener('abort', () => clearInterval(timer), { once: true });
  }

  async #renewOrLose(run: LongPollRun, session: WorkerSession): Promise<void> {
    if ((await this.#renew(session)) === 'gone') run.lose(session);
  }

  #heldSession(): WorkerSession | null {
    return this.#run?.session ?? null;
  }

  async #unregisterSession(session: WorkerSession | null): Promise<void> {
    if (session === null) return;
    session.lost.abort();
    try {
      await fetch(this.#buildSessionUrl(session), {
        method: 'DELETE',
        headers: this.#sessionHeaders(session),
      });
    } catch {}
  }

  #atCapacity(): boolean {
    if (this.#delivery?.full === true) {
      if (this.#delivery.shouldWarnFull()) {
        console.warn(
          `[weft] LongPollWorker result buffer full (${String(this.#delivery.unacknowledgedCount)}); declining new tasks until the backlog drains`,
        );
      }
      return true;
    }
    return this.#inFlight >= (this.#options.concurrency ?? DEFAULT_CONCURRENCY);
  }

  #pause(run: LongPollRun, milliseconds: number): Promise<void> {
    return (this.#options.sleep ?? ((ms) => sleep(ms, run.controller.signal)))(milliseconds);
  }

  async #pollOnce(run: LongPollRun, session: WorkerSession): Promise<void> {
    const response = await fetch(this.#buildPollUrl(session), {
      headers: this.#sessionHeaders(session),
      signal: AbortSignal.any([run.controller.signal, session.lost.signal]),
    });
    if (response.status === 204) return;
    if (!response.ok) {
      if (await isSessionGone(response)) run.lose(session);
      await this.#pause(run, 1000);
      return;
    }
    const task = (await response.json()) as PolledTask;
    if (!run.controller.signal.aborted) void this.#executeTask(run, task);
  }

  /** The one loop of a run: it alone registers, and polls the session it holds. */
  async #drive(run: LongPollRun): Promise<void> {
    const { signal } = run.controller;
    while (!signal.aborted) {
      const { session } = run;
      if (session === null) {
        await this.#register(run);
        continue;
      }
      if (this.#atCapacity()) {
        await this.#pause(run, 100);
        continue;
      }

      try {
        await this.#pollOnce(run, session);
      } catch {
        // A poll abandoned because its session went is followed by registering at once.
        if (!signal.aborted && run.session === session) await this.#pause(run, 1000);
      }
    }
  }

  async #sendHeartbeat(task: PolledTask, details?: unknown): Promise<void> {
    const controller = this.#taskAbortControllers.get(task.operationId, task.attemptToken);
    if (controller === undefined || controller.signal.aborted) return;
    const normalizedDetails = details === undefined ? undefined : normalizeWorkerJsonValue(details);
    const session = this.#heldSession();
    if (session === null) return;
    try {
      const response = await fetch(this.#buildSessionUrl(session, 'heartbeat'), {
        method: 'POST',
        headers: { ...this.#sessionHeaders(session), 'Content-Type': 'application/json' },
        body: JSON.stringify({
          operationId: task.operationId,
          workerId: task.workerId,
          attemptToken: task.attemptToken,
          ...(normalizedDetails !== undefined ? { details: normalizedDetails } : {}),
        }),
        signal: session.lost.signal,
      });
      if (!response.ok) return;
      const body = (await response.json()) as {
        ok?: boolean;
        cancelled?: boolean;
        reason?: string;
      };
      if (body.cancelled === true) {
        // Clears this attempt's automatic heartbeat interval too (COR-2295),
        // so an activity that ignores its signal stops heartbeating.
        this.#taskAbortControllers.cancel(
          task.operationId,
          task.attemptToken,
          body.reason ?? DEFAULT_CANCELLED_TASK_ERROR,
        );
      }
    } catch {}
  }

  async #executeTask(run: LongPollRun, task: PolledTask): Promise<void> {
    this.#inFlight += 1;
    run.inFlight += 1;

    const taskAbortController = new AbortController();
    this.#taskAbortControllers.set(task.operationId, task.attemptToken, taskAbortController);
    const heartbeatTimer = setInterval(
      () => void this.#sendHeartbeat(task),
      this.#options.heartbeatIntervalMs ?? DEFAULT_HEARTBEAT_INTERVAL_MS,
    );
    this.#taskAbortControllers.setHeartbeatTimer(
      task.operationId,
      task.attemptToken,
      heartbeatTimer,
    );

    try {
      await this.#executeKnownTask(task, taskAbortController);
    } catch (error) {
      await this.#deliverTaskError(task, taskAbortController, error);
    } finally {
      clearInterval(heartbeatTimer);
      this.#taskAbortControllers.delete(task.operationId, task.attemptToken);
      this.#inFlight -= 1;
      run.inFlight -= 1;
    }
  }

  async #executeKnownTask(task: PolledTask, taskAbortController: AbortController): Promise<void> {
    const delivery = this.#requireDelivery();
    const activityFunction = Object.hasOwn(this.#activities, task.activityName)
      ? this.#activities[task.activityName]
      : undefined;
    if (activityFunction === undefined) {
      await delivery.deliver({
        operationId: task.operationId,
        ...(task.workerId === undefined ? {} : { workerId: task.workerId }),
        attemptToken: task.attemptToken,
        status: 'failed',
        error: `Unknown activity: ${task.activityName}`,
      });
      return;
    }
    const result = await executeWithInterceptors(
      activityFunction,
      task,
      this.#composedInterceptor,
      taskAbortController.signal,
      (details) => void this.#sendHeartbeat(task, details),
    );
    await delivery.deliver({
      operationId: task.operationId,
      ...(task.workerId === undefined ? {} : { workerId: task.workerId }),
      attemptToken: task.attemptToken,
      status: 'completed',
      value: normalizeWorkerJsonValue(result),
    });
  }

  async #deliverTaskError(
    task: PolledTask,
    taskAbortController: AbortController,
    error: unknown,
  ): Promise<void> {
    await this.#requireDelivery().deliver({
      operationId: task.operationId,
      ...(task.workerId === undefined ? {} : { workerId: task.workerId }),
      attemptToken: task.attemptToken,
      ...(taskAbortController.signal.aborted
        ? {
            status: 'cancelled',
            cancelled: true,
            error: cancellationErrorMessage(taskAbortController.signal),
          }
        : { status: 'failed', error: error instanceof Error ? error.message : String(error) }),
    });
  }

  /**
   * The result delivery, which registration creates before the first task is polled and nothing
   * clears afterwards.
   */
  #requireDelivery(): LongPollResultDelivery {
    if (this.#delivery === null) throw new Error('LongPollWorker is not registered.');
    return this.#delivery;
  }
}
