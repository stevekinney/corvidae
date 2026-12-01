/**
 * The in-isolate replacement for `bun:test`. The host bundler resolves `bun:test` to this module,
 * so a suite written against `bun:test` registers its cases here and runs inside workerd. Only the
 * names exported below exist; any other import fails the bundle, and the modifiers that Bun
 * supports but this runner does not throw when the suite evaluates.
 */
import { expect as jestExpect } from 'expect';
import { fn, spyOn as jestSpyOn } from 'jest-mock';

import {
  currentRegistrationScope,
  registerCase,
  registerScope,
  type Hook,
  type Scope,
} from './registry.ts';

const UNSUPPORTED_SNAPSHOT_MATCHERS = [
  'toMatchSnapshot',
  'toMatchInlineSnapshot',
  'toThrowErrorMatchingSnapshot',
  'toThrowErrorMatchingInlineSnapshot',
] as const;

function unsupportedSnapshot(name: string): () => never {
  return () => {
    throw new Error(
      `${name} is not supported by @lostgradient/workerd-testing: snapshots need a host file to write to`,
    );
  };
}

jestExpect.extend(
  Object.fromEntries(
    UNSUPPORTED_SNAPSHOT_MATCHERS.map((name) => [name, unsupportedSnapshot(name)]),
  ),
);

function refused(name: string): () => never {
  return () => {
    throw new Error(
      `${name} is not supported by @lostgradient/workerd-testing: write one explicit case instead`,
    );
  };
}

/** The runner never checks Jest's assertion counts, so the calls that set one are refused. */
function refusedAssertionCount(name: string): () => never {
  return () => {
    throw new Error(
      `${name} is not supported by @lostgradient/workerd-testing: nothing checks the count, so assert the outcome directly`,
    );
  };
}

for (const name of ['assertions', 'hasAssertions'] as const) {
  Object.defineProperty(jestExpect, name, { value: refusedAssertionCount(`expect.${name}`) });
}

export const expect = jestExpect;

function withRefusedModifiers<Target extends object>(
  target: Target,
  prefix: string,
  modifiers: readonly string[],
): Target {
  for (const modifier of modifiers) {
    Object.defineProperty(target, modifier, { value: refused(`${prefix}.${modifier}`) });
  }
  return target;
}

type CaseBody = () => unknown;

function declareCase(name: string, body: CaseBody): void {
  registerCase(name, body);
}

function declareDescribe(name: string, body: () => unknown): void {
  registerScope(name, body);
}

const CASE_MODIFIERS = [
  'skip',
  'only',
  'todo',
  'each',
  'if',
  'skipIf',
  'todoIf',
  'failing',
  'concurrent',
  'serial',
] as const;
const DESCRIBE_MODIFIERS = ['skip', 'only', 'todo', 'each', 'if', 'skipIf', 'todoIf'] as const;

export const test = withRefusedModifiers(declareCase, 'test', CASE_MODIFIERS);
export const it = withRefusedModifiers(
  (name: string, body: CaseBody) => declareCase(name, body),
  'it',
  CASE_MODIFIERS,
);
export const describe = withRefusedModifiers(declareDescribe, 'describe', DESCRIBE_MODIFIERS);

function hookRegistrar(select: (scope: Scope) => Hook[]): (hook: Hook) => void {
  return (hook) => {
    select(currentRegistrationScope()).push(hook);
  };
}

export const beforeAll = hookRegistrar((scope) => scope.beforeAll);
export const afterAll = hookRegistrar((scope) => scope.afterAll);
export const beforeEach = hookRegistrar((scope) => scope.beforeEach);
export const afterEach = hookRegistrar((scope) => scope.afterEach);

export const spyOn = jestSpyOn;
export const mock = fn;
