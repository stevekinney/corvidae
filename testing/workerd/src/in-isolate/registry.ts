/**
 * The in-isolate case registry. The `bun:test` stand-in records into it while the suite module
 * evaluates, and the runner Durable Object reads it. Both import this one module, so they share it
 * for the life of the isolate.
 */
export type Hook = () => unknown;

export type Scope = {
  name: string;
  parent: Scope | undefined;
  beforeAll: Hook[];
  afterAll: Hook[];
  beforeEach: Hook[];
  afterEach: Hook[];
  /** Cases in this scope and every scope nested in it that have not finished. */
  remaining: number;
  started: boolean;
  ended: boolean;
  beforeAllError: unknown;
  hasBeforeAllError: boolean;
};

export type RegisteredCase = {
  id: number;
  path: string[];
  body: () => unknown;
  scope: Scope;
};

function createScope(name: string, parent: Scope | undefined): Scope {
  return {
    name,
    parent,
    beforeAll: [],
    afterAll: [],
    beforeEach: [],
    afterEach: [],
    remaining: 0,
    started: false,
    ended: false,
    beforeAllError: undefined,
    hasBeforeAllError: false,
  };
}

const rootScope: Scope = createScope('', undefined);
export const cases: RegisteredCase[] = [];

let currentScope: Scope = rootScope;

export function currentRegistrationScope(): Scope {
  return currentScope;
}

/** Names of the scopes from the outermost describe to `scope`, excluding the unnamed root. */
function scopePath(scope: Scope): string[] {
  const names: string[] = [];
  for (
    let cursor: Scope | undefined = scope;
    cursor?.parent !== undefined;
    cursor = cursor.parent
  ) {
    names.unshift(cursor.name);
  }
  return names;
}

/** Scopes from the root down to `scope`. */
export function scopeChain(scope: Scope): Scope[] {
  const chain: Scope[] = [];
  for (let cursor: Scope | undefined = scope; cursor !== undefined; cursor = cursor.parent) {
    chain.unshift(cursor);
  }
  return chain;
}

/**
 * Register a describe scope. The body must register everything synchronously: anything it
 * registered after an `await` would land in the parent scope, so a body that returns a promise
 * is refused.
 */
export function registerScope(name: string, body: () => unknown): void {
  const scope = createScope(name, currentScope);
  const previous = currentScope;
  currentScope = scope;
  let returned: unknown;
  try {
    returned = body();
  } finally {
    currentScope = previous;
  }
  if (typeof (returned as { then?: unknown } | undefined)?.then === 'function') {
    throw new Error(
      `describe("${name}"): a describe callback must be synchronous in @lostgradient/workerd-testing; register cases and hooks before any await`,
    );
  }
}

export function registerCase(name: string, body: () => unknown): void {
  const scope = currentScope;
  cases.push({ id: cases.length, path: [...scopePath(scope), name], body, scope });
  for (const member of scopeChain(scope)) member.remaining += 1;
}
