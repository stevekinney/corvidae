/**
 * The host and the clock the "Paired Workers" tests stand in (COR-3264). The host answers the five
 * Worker operations from what a test puts in it; the clock moves only when a test moves it.
 */
import { fireEvent, render, waitFor, within } from '@testing-library/svelte';
import { flushSync, type Component, type ComponentProps } from 'svelte';

import { ConnectionMonitor } from '~/src/application/connection.svelte.ts';
import { installFetchImplementation } from '~/src/lib/live-source/fetch.test-support.ts';
import { createQueryClient } from '~/src/lib/query.ts';
import type { PrincipalStore } from '~/src/lib/scopes.svelte.ts';
import { realClient } from '~/src/lib/workers-route.test-support.ts';
import type { EnrolledWorker, PairingClock } from './paired-workers-data.ts';
import PairedWorkersSection from './paired-workers-section.svelte';
import WorkersRouteTestHarness from './workers-route-test-harness.test-harness.svelte';

/** The pairing code every test looks for where it must not be. */
export const CANARY = 'CANARY-7QXM-ZT4K-9WPD';

type Operation = 'list' | 'pairing.create' | 'pairing.get' | 'pairing.cancel' | 'revoke';
type Handler = (params: Record<string, unknown>) => unknown;

/** A fault as the host answers one. */
export class Fault extends Error {
  readonly status: number;
  readonly reason: string | undefined;

  constructor(status: number, reason?: string) {
    super('a fault message no page shows');
    this.status = status;
    this.reason = reason;
  }
}

/**
 * Lets answers and what they redraw settle, without moving the test's clock. The host answers in
 * microtasks and the query cache tells the page on a zero-delay timer, and zero-delay timers run in
 * the order they were set, so each round is behind everything the round before it started.
 */
export async function settle(rounds = 6): Promise<void> {
  // load-proof: a round is a place in the timer queue, not a time, so a slow host runs the same ones.
  for (let round = 0; round < rounds; round += 1) {
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  }
  flushSync();
}

function renderPage(component: Component<any>, properties: Record<string, unknown>) {
  return render(WorkersRouteTestHarness, {
    props: { client: realClient(), component, ...properties } as ComponentProps<
      typeof WorkersRouteTestHarness
    >,
  });
}

export class TestClock implements PairingClock {
  #now = 1_800_000_000_000;
  #waiting: { readonly at: number; readonly run: () => void }[] = [];

  now(): number {
    return this.#now;
  }

  after(milliseconds: number, run: () => void): () => void {
    const entry = { at: this.#now + milliseconds, run };
    this.#waiting.push(entry);
    return () => {
      this.#waiting = this.#waiting.filter((each) => each !== entry);
    };
  }

  /** Moves the clock, running what falls due in order and letting each settle. */
  async pass(milliseconds: number): Promise<void> {
    const end = this.#now + milliseconds;
    for (;;) {
      const due = this.#waiting.filter(({ at }) => at <= end).toSorted((a, b) => a.at - b.at)[0];
      if (due === undefined) break;
      this.#waiting = this.#waiting.filter((each) => each !== due);
      this.#now = Math.max(this.#now, due.at);
      due.run();
      await settle(1);
    }
    this.#now = end;
    await settle();
  }
}

export class TestHost {
  readonly calls: { readonly operation: Operation; readonly params: Record<string, unknown> }[] =
    [];
  workers: EnrolledWorker[] = [];
  scopes: readonly string[] | undefined = ['settings:write'];
  readonly #clock: TestClock;
  readonly #handlers = new Map<Operation, Handler>();
  readonly #restore: () => void;
  #codes = 0;

  constructor(clock: TestClock) {
    this.#clock = clock;
    const other = globalThis.fetch;
    this.#restore = installFetchImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url.endsWith('/host/session')) {
        if (this.scopes === undefined) throw new TypeError('no answer');
        return Response.json({ subject: 'anonymous:local', scopes: this.scopes });
      }
      const body: unknown = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
      const method = Reflect.get(Object(body), 'method') as unknown;
      if (typeof method !== 'string' || !method.startsWith('interborough.workers.')) {
        return other(input, init);
      }
      const operation = method.slice('interborough.workers.'.length) as Operation;
      const params = Reflect.get(Object(body), 'params') as Record<string, unknown>;
      this.calls.push({ operation, params });
      return this.#respond(operation, params, init?.signal ?? undefined);
    });
  }

  async #respond(
    operation: Operation,
    params: Record<string, unknown>,
    signal: AbortSignal | undefined,
  ): Promise<Response> {
    const aborted = Promise.withResolvers<never>();
    signal?.addEventListener('abort', () => aborted.reject(signal.reason));
    try {
      const handler = this.#handlers.get(operation) ?? ((each) => this.#usual(operation, each));
      const answer = Promise.resolve().then(() => handler(params));
      const result = await Promise.race([answer, aborted.promise]);
      return Response.json({ jsonrpc: '2.0', id: 1, result });
    } catch (error) {
      if (!(error instanceof Fault)) throw error;
      const data = {
        httpStatus: error.status,
        ...(error.reason === undefined ? {} : { reason: error.reason }),
      };
      return Response.json({
        jsonrpc: '2.0',
        id: 1,
        error: { code: -32_000, message: error.message, data },
      });
    }
  }

  #usual(operation: Operation, params: Record<string, unknown>): unknown {
    switch (operation) {
      case 'list':
        return { workers: this.workers };
      case 'pairing.create':
        this.#codes += 1;
        return {
          code: this.#codes === 1 ? CANARY : `${CANARY}-${String(this.#codes)}`,
          codeId: `code-${String(this.#codes)}`,
          expiresAt: this.#clock.now() + 300_000,
          scopeId: 'scope-1',
          origin: 'http://127.0.0.1:4500',
        };
      case 'pairing.get':
        return { state: 'unused' };
      case 'pairing.cancel':
        return { cancelled: true };
      case 'revoke':
        this.workers = this.workers.map((each) =>
          each.installationId === params['installationId'] ? { ...each, state: 'revoked' } : each,
        );
        return { revoked: true };
    }
  }

  /** Answers `operation` with `handler` from now on. A handler may throw a {@link Fault}. */
  on(operation: Operation, handler: Handler): void {
    this.#handlers.set(operation, handler);
  }

  /** Answers `operation` with `fault` from now on. */
  refuse(operation: Operation, status: number, reason?: string): void {
    this.on(operation, () => {
      throw new Fault(status, reason);
    });
  }

  /** Never answers `operation` from now on. */
  ignore(operation: Operation): void {
    this.on(operation, () => new Promise(() => {}));
  }

  /** Answers `operation` as a host does again. */
  usual(operation: Operation): void {
    this.#handlers.delete(operation);
  }

  /** The operations asked for, but the reads of the list. */
  get changes(): string[] {
    return this.calls.map(({ operation }) => operation).filter((name) => name !== 'list');
  }

  count(operation: Operation): number {
    return this.calls.filter((call) => call.operation === operation).length;
  }

  restore(): void {
    this.#restore();
  }
}

/** A Worker the host has a record of. */
export function enrolled(overrides: Partial<EnrolledWorker> = {}): EnrolledWorker {
  return {
    installationId: 'aaaaaaaa-1111-4111-8111-111111111111',
    label: 'Studio laptop',
    state: 'active',
    generation: 1,
    ...overrides,
  };
}

/** What a person sees and presses, wherever on the page it is. */
export class Page {
  readonly view: ReturnType<typeof renderPage>;
  readonly queryClient = createQueryClient();
  readonly #connection = new ConnectionMonitor({ probe: () => new Promise(() => {}) });
  store!: PrincipalStore;

  constructor(
    clock: PairingClock,
    component: Component<any> = PairedWorkersSection,
    /** What the page shows above the section, which the page itself says when it is the one drawn. */
    above: 'loading' | 'empty' | 'other' = 'other',
  ) {
    // The page's own reads fail at once, not after the retries a test would wait for.
    this.queryClient.setDefaultOptions({
      queries: { ...this.queryClient.getDefaultOptions().queries, retry: false },
    });
    this.view = renderPage(component, {
      queryClient: this.queryClient,
      componentProps: component === PairedWorkersSection ? { clock, above } : {},
      onPrincipalStore: (store: PrincipalStore) => (this.store = store),
      connection: this.#connection,
    });
  }

  /** Loses the server or finds it again, as the shell's own probe would say. */
  async reach(server: 'lost' | 'found'): Promise<void> {
    this.#connection.unreachable = server === 'lost';
    await settle();
  }

  get section(): HTMLElement {
    return this.view.getByRole('region', { name: 'Paired Workers' });
  }

  /** The open dialog, or `null`. */
  get dialog(): HTMLElement | null {
    const open = [...document.querySelectorAll<HTMLElement>('dialog')].filter(
      (each) => each.hasAttribute('open') && each.querySelector('.cinder-modal__panel') !== null,
    );
    if (open.length > 1) throw new Error('two dialogs are open');
    return open[0] ?? null;
  }

  /** What `within` says, with its spaces as a person sees them. */
  text(within: HTMLElement | null = this.dialog): string {
    return (within?.textContent ?? '').replaceAll(/\s+/g, ' ').trim();
  }

  /** The names of the buttons of the dialog, but its corner close button. */
  get controls(): string[] {
    return this.buttonsIn(this.dialog);
  }

  buttonsIn(root: HTMLElement | null): string[] {
    return [...(root?.querySelectorAll<HTMLElement>('button') ?? [])]
      .filter((button) => !button.classList.contains('cinder-modal__close'))
      .map((button) => button.getAttribute('aria-label') ?? this.text(button));
  }

  async press(name: string | RegExp, root: HTMLElement | null = this.dialog): Promise<void> {
    if (root === null) throw new Error('no dialog is open');
    const button = within(root)
      .getAllByRole('button', { name })
      .find((each) => !each.classList.contains('cinder-modal__close'));
    await fireEvent.click(button!);
    await settle();
  }

  async pressCorner(): Promise<void> {
    await fireEvent.click(this.dialog!.querySelector('.cinder-modal__close')!);
    await settle();
  }

  async escape(): Promise<void> {
    this.dialog!.dispatchEvent(new window.Event('cancel', { cancelable: true }));
    await settle();
  }

  async closed(): Promise<void> {
    await waitFor(() => {
      if (this.dialog !== null) throw new Error(`a dialog is open: ${this.text()}`);
    });
    await settle();
  }

  /** Opens the dialog, and names the Worker without asking for a code. */
  async openPairing(name = 'Studio laptop'): Promise<void> {
    await this.press('Pair a Worker', this.section);
    await fireEvent.input(within(this.dialog!).getByLabelText('Name'), { target: { value: name } });
  }

  /** Opens the dialog and gets to where the code is shown. */
  async showCode(name?: string): Promise<void> {
    await this.openPairing(name);
    await this.press('Create code');
  }

  async openRemoval(installationId: string): Promise<void> {
    const row = this.section.querySelector<HTMLElement>(`[data-worker="${installationId}"]`);
    await this.press(/^Remove access/, row);
  }

  async confirmRemoval(installationId: string): Promise<void> {
    const characters = installationId.slice(0, 8);
    await fireEvent.input(within(this.dialog!).getByLabelText(`Type ${characters} to confirm`), {
      target: { value: characters },
    });
    await this.press('Remove access');
  }
}
