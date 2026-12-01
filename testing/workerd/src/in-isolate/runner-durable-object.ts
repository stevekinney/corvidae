/**
 * The Durable Object every case runs inside. Running cases here, rather than in separate top-level
 * requests, keeps a stub or storage handle opened in `beforeAll` usable in a later case: workerd
 * refuses to reuse I/O across requests, and this object's one isolate carries it from case to case.
 */
import { cases, scopeChain, type Hook, type RegisteredCase, type Scope } from './registry.ts';

export type CaseOutcome =
  { ok: true } | { ok: false; name: string; message: string; stack: string };

export type CaseListing = { id: number; path: string[] }[];

function describeFailure(thrown: unknown): CaseOutcome {
  if (thrown instanceof Error) {
    return { ok: false, name: thrown.name, message: thrown.message, stack: thrown.stack ?? '' };
  }
  return { ok: false, name: 'Error', message: String(thrown), stack: '' };
}

async function runHooks(hooks: readonly Hook[]): Promise<void> {
  for (const hook of hooks) await hook();
}

/** Scopes whose `beforeAll` ran and whose `afterAll` has not, outermost first. */
const openScopes: Scope[] = [];

/**
 * Finish every open scope the next case is outside of, innermost first. A scope's cases are
 * contiguous in registration order and run in that order, so once a case outside a scope runs, no
 * case of it is left to run, even when a name filter skipped its last ones.
 */
async function closeScopesOutside(
  chain: readonly Scope[],
  record: (thrown: unknown) => void,
): Promise<void> {
  for (let top = openScopes.at(-1); top !== undefined; top = openScopes.at(-1)) {
    if (!top.ended && chain.includes(top)) return;
    openScopes.pop();
    await finishScope(top, record);
  }
}

async function runCase(registered: RegisteredCase): Promise<CaseOutcome> {
  const chain = scopeChain(registered.scope);
  let failure: CaseOutcome | undefined;
  const record = (thrown: unknown): void => {
    failure ??= describeFailure(thrown);
  };
  const finished = chain.find((scope) => scope.ended);
  if (finished !== undefined) {
    return describeFailure(
      new Error(
        `The group "${finished.name}" already ran its afterAll hooks. @lostgradient/workerd-testing runs cases in registration order, so run bun test without --randomize.`,
      ),
    );
  }
  await closeScopesOutside(chain, record);
  try {
    for (const scope of chain) {
      if (!scope.started) {
        scope.started = true;
        openScopes.push(scope);
        try {
          await runHooks(scope.beforeAll);
        } catch (thrown) {
          scope.beforeAllError = thrown;
          scope.hasBeforeAllError = true;
        }
      }
      if (scope.hasBeforeAllError) throw scope.beforeAllError;
    }
    for (const scope of chain) await runHooks(scope.beforeEach);
    await registered.body();
  } catch (thrown) {
    record(thrown);
  }
  for (const scope of chain.toReversed()) {
    try {
      await runHooks(scope.afterEach);
    } catch (thrown) {
      record(thrown);
    }
  }
  for (const scope of chain.toReversed()) {
    scope.remaining -= 1;
    if (scope.remaining === 0) await finishScope(scope, record);
  }
  return failure ?? { ok: true };
}

async function finishScope(
  scope: { started: boolean; ended: boolean; afterAll: Hook[] },
  record: (thrown: unknown) => void,
): Promise<void> {
  if (scope.ended || !scope.started) return;
  scope.ended = true;
  try {
    await runHooks(scope.afterAll);
  } catch (thrown) {
    record(thrown);
  }
}

/** Run the `afterAll` hooks of every scope that started and has not finished. */
async function finish(): Promise<CaseOutcome> {
  let failure: CaseOutcome | undefined;
  const seen = new Set<unknown>();
  for (const registered of cases.toReversed()) {
    for (const scope of scopeChain(registered.scope).toReversed()) {
      if (seen.has(scope)) continue;
      seen.add(scope);
      await finishScope(scope, (thrown) => {
        failure ??= describeFailure(thrown);
      });
    }
  }
  return failure ?? { ok: true };
}

function json(value: unknown): Response {
  return new Response(JSON.stringify(value), { headers: { 'content-type': 'application/json' } });
}

export class WorkerdTestingRunner {
  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === '/__list') {
      const listing: CaseListing = cases.map(({ id, path }) => ({ id, path }));
      return json(listing);
    }
    if (url.pathname === '/__run') {
      const registered = cases[Number(url.searchParams.get('id'))];
      if (registered === undefined) return new Response('unknown case', { status: 404 });
      return json(await runCase(registered));
    }
    if (url.pathname === '/__finish') return json(await finish());
    return new Response('not found', { status: 404 });
  }
}
