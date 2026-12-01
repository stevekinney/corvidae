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

export const rootScope: Scope = createScope('', undefined);
export const cases: RegisteredCase[] = [];

let currentScope: Scope = rootScope;

export function currentRegistrationScope(): Scope {
  return currentScope;
}

/** Names of the scopes from the outermost describe to `scope`, excluding the unnamed root. */
export function scopePath(scope: Scope): string[] {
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

export function registerScope(name: string, body: () => void): void {
  const scope = createScope(name, currentScope);
  const previous = currentScope;
  currentScope = scope;
  try {
    body();
  } finally {
    currentScope = previous;
  }
}

export function registerCase(name: string, body: () => unknown): void {
  const scope = currentScope;
  cases.push({ id: cases.length, path: [...scopePath(scope), name], body, scope });
  for (const member of scopeChain(scope)) member.remaining += 1;
}
