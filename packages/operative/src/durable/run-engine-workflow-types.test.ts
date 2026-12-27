/**
 * The workflow types `createRunEngine` can register are the types a host that schedules by type
 * reserves, and the module that lists them is safe for a browser to read.
 */
import { MemoryStorage } from '@lostgradient/storage';
import { Engine, workflow } from '@lostgradient/weft';
import { describe, expect, it, spyOn } from 'bun:test';

import { createRunEngine, type CreateRunEngineOptions } from './create-run-engine';
import {
  isRunEngineWorkflowType,
  RUN_ENGINE_WORKFLOW_TYPE,
  RUN_ENGINE_WORKFLOW_TYPES,
} from './run-engine-workflow-types';

const named = (name: string) =>
  workflow({ name }).execute(async function* (ctx) {
    return yield* ctx.run(() => Promise.resolve('idle'));
  });

/** What `createRunEngine` handed to `Engine.create` for the workflows a host may leave out. */
async function engineOptions(
  given: Pick<CreateRunEngineOptions, 'goalWorkflow' | 'modelWorkflow'>,
): Promise<Record<string, unknown>> {
  const create = spyOn(Engine, 'create');
  try {
    const { engine } = await createRunEngine({
      storage: new MemoryStorage(),
      runWorkflow: named('agentRun'),
      ...given,
      recover: false,
    });
    engine[Symbol.dispose]();
    return { ...create.mock.calls[0]?.[0] };
  } finally {
    create.mockRestore();
  }
}

/** The types handed to `Engine.create`, which is the engine's whole registry. */
async function registeredTypes(
  given: Pick<CreateRunEngineOptions, 'goalWorkflow' | 'modelWorkflow'>,
): Promise<string[]> {
  const { workflows } = await engineOptions(given);
  return Object.keys(workflows ?? {}).toSorted();
}

const goalWorkflow = named('goalRun');
const modelWorkflow = { definition: named('model'), interceptor: {} };

/** One way a module can reach another, and the pattern that finds it. */
const IMPORT_FORMS: readonly { readonly form: string; readonly pattern: RegExp }[] = [
  // `import x from './x'`, `import './x'`, and `import type`.
  { form: 'import statement', pattern: /^\s*import\s/m },
  // `export * from './x'` and `export { x } from './x'`, which load the module as an import does.
  { form: "from '", pattern: /\bfrom\s*'/ },
  { form: 'from "', pattern: /\bfrom\s*"/ },
  { form: 'import(', pattern: /\bimport\s*\(/ },
  { form: 'require(', pattern: /\brequire\s*\(/ },
];

/** The forms of import `source` contains, which is none for a module a browser can read alone. */
function importFormsIn(source: string): string[] {
  return IMPORT_FORMS.filter(({ pattern }) => pattern.test(source)).map(({ form }) => form);
}

describe('the types a Bureau’s run engine reserves', () => {
  it('are the agent run, the heartbeat tick, the goal, the model call, and the schedule tick', () => {
    expect([...RUN_ENGINE_WORKFLOW_TYPES].toSorted()).toEqual([
      'agentRun',
      'durableHeartbeatTick',
      'goalRun',
      'model',
      'scheduleTick',
    ]);
    expect(RUN_ENGINE_WORKFLOW_TYPE.agentRun).toBe('agentRun');
  });

  it('are exactly the types the engine registers when the host gives every workflow', async () => {
    expect(await registeredTypes({ goalWorkflow, modelWorkflow })).toEqual(
      [...RUN_ENGINE_WORKFLOW_TYPES].toSorted(),
    );
  });

  it('are registered without the goal and the model call when the host gives neither', async () => {
    expect(await registeredTypes({})).toEqual(['agentRun', 'durableHeartbeatTick', 'scheduleTick']);
    expect(await registeredTypes({ goalWorkflow })).not.toContain('model');
  });

  it('give the engine the model call’s interceptor, and send only its Activities to Workers', async () => {
    const options = await engineOptions({ modelWorkflow });
    expect(options['activityExecution']).toEqual({ mode: 'remote', workflowTypes: ['model'] });
    const interceptors = options['interceptors'] as readonly unknown[];
    expect(interceptors).toHaveLength(1);
    expect(interceptors[0]).toBe(modelWorkflow.interceptor);
  });

  it('leave the engine’s options as they were when the host gives no model call', async () => {
    const options = await engineOptions({ goalWorkflow });
    expect(options).not.toContainKey('activityExecution');
    expect(options).not.toContainKey('interceptors');
  });

  it('are listed by a module that imports nothing, so a browser can read them alone', async () => {
    const source = await Bun.file(
      new URL('./run-engine-workflow-types.ts', import.meta.url),
    ).text();
    expect(importFormsIn(source)).toEqual([]);
  });
});

describe('the check that a module imports nothing', () => {
  it.each([
    [
      'an import statement',
      "import { a } from './a';\nexport const b = 1;",
      ['import statement', "from '"],
    ],
    ['a side-effect import', "import './a';", ['import statement']],
    ['a re-export from a single-quoted path', "export { a } from './a';", ["from '"]],
    ['a re-export from a double-quoted path', 'export * from "./a";', ['from "']],
    ['a dynamic import', "export const load = () => import('./a');", ['import(']],
    ['a require call', "const a = require('./a');", ['require(']],
  ])('refuses %s', (_name, source, forms) => {
    expect(importFormsIn(source)).toEqual(forms);
  });

  it('passes a module that only declares values', () => {
    expect(importFormsIn("export const A = { b: 'from here' } as const;\n")).toEqual([]);
  });
});

describe('isRunEngineWorkflowType', () => {
  it('names every type createRunEngine reserves and no other', () => {
    for (const type of RUN_ENGINE_WORKFLOW_TYPES) expect(isRunEngineWorkflowType(type)).toBe(true);
    expect(isRunEngineWorkflowType('nightly-report')).toBe(false);
  });
});
