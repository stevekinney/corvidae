/**
 * A Bureau with all four kinds of definition over memory (COR-3421), and a storage that can refuse
 * to write editor records, which is a process stopping between a definition's commit and its
 * editor's.
 */
import { createAgent } from '@lostgradient/operative';
import { MemoryStorage, type Storage } from '@lostgradient/storage';

import type { AgentDefinitions } from '../agent-catalog.ts';
import type { Bureau } from '../bureau-types/facade.ts';
import type { BureauOptions } from '../bureau-types/options.ts';
import { createBureau } from '../create-bureau.ts';
import { newEncryptionKey } from '../hooks/hooks.test-support.ts';
import type { DefinitionReference } from '../definition-editor.ts';
import { KNOWN_MODEL } from './agent-file-fixtures.test-support.ts';
import { createMemoryDefinitionSource } from './memory-definition-source.test-support.ts';
import { createVendorCatalog } from './vendor-catalog.test-support.ts';
import { AGENT_STEP } from './workflow-file-fixtures.test-support.ts';

export const ALICE = 'api-key:alice';
export const BOB = 'api-key:bob';
export const UNKNOWN = { by: 'unknown' } as const;
export const DEPLOYMENT = { by: 'deployment' } as const;
export const person = (principal: string) => ({ by: 'person', principal }) as const;

export const agentDefinition = (instructions = 'Be careful.\n') => ({
  model: KNOWN_MODEL,
  instructions,
});

export const workflowDefinition = (
  name: string,
  message = 'Write the digest',
  agentName = 'writer',
) => ({
  name,
  trigger: { kind: 'schedule' as const, spec: '1h' },
  steps: [{ ...AGENT_STEP, input: { agent: agentName, message } }],
});

/** Where the editor records live: the stored form, spelled out. */
export const EDITOR_KEYS = 'bureau-definition-editor:v1:';

export interface EditorWorld {
  readonly bureau: Bureau<AgentDefinitions>;
  readonly storage: MemoryStorage;
  readonly agentSource: ReturnType<typeof createMemoryDefinitionSource<'agent'>>;
  readonly workflowSource: ReturnType<typeof createMemoryDefinitionSource<'workflow'>>;
  /**
   * From now on editor records cannot be written, as if the process stopped before them; with a
   * `prefix`, only the records under it.
   */
  stopRecording(prefix?: string): void;
  editorOf(reference: DefinitionReference): ReturnType<Bureau['editorOf']>;
  dispose(): Promise<void>;
}

export interface EditorWorldOptions {
  readonly storage?: MemoryStorage;
  readonly agentSource?: EditorWorld['agentSource'];
  readonly workflowSource?: EditorWorld['workflowSource'];
  readonly overrides?: Partial<BureauOptions<AgentDefinitions>>;
}

const agent = (name: string) =>
  createAgent({ name, generate: async () => ({ content: name, toolCalls: [] }) });

export async function openEditorWorld(options: EditorWorldOptions = {}): Promise<EditorWorld> {
  const storage = options.storage ?? new MemoryStorage();
  let stopped: string | undefined;
  const gated = new Proxy(storage, {
    get(target, property) {
      const value: unknown = Reflect.get(target, property, target);
      if (typeof value !== 'function') return value;
      if (property !== 'put') return value.bind(target);
      return async (key: string, bytes: Uint8Array) => {
        if (stopped !== undefined && key.startsWith(stopped)) {
          throw new Error('the process stopped');
        }
        await target.put(key, bytes);
      };
    },
  }) satisfies Storage;
  const agentSource = options.agentSource ?? createMemoryDefinitionSource('agent', { tools: {} });
  const workflowSource = options.workflowSource ?? createMemoryDefinitionSource('workflow');
  const bureau = await createBureau<AgentDefinitions>({
    agents: { writer: agent('writer'), helper: agent('helper') },
    agentSource: agentSource.source,
    workflowSource: workflowSource.source,
    storage: gated,
    durable: true,
    maintenance: 'manual',
    durableOwnership: { ownership: 'none' },
    answerEncryption: { current: await newEncryptionKey() },
    hooks: {},
    webhooks: {
      targets: [],
      fetch: (() => Promise.reject(new Error('no request is made'))) as unknown as typeof fetch,
      sleep: () => Promise.resolve(),
    },
    models: {
      catalog: createVendorCatalog().descriptors,
      generate: () => async () => ({ content: 'file', toolCalls: [] }),
    },
    onDiagnostic: () => {},
    ...options.overrides,
  });
  return {
    bureau,
    storage,
    agentSource,
    workflowSource,
    stopRecording(prefix = EDITOR_KEYS) {
      stopped = prefix;
    },
    editorOf: (reference) => bureau.editorOf(reference),
    dispose: () => bureau.dispose(),
  };
}
