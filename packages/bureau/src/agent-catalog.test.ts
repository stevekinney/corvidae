import {
  createAgent,
  createDefaultRuntimeServices,
  stopWhen,
  withBackendDescriptors,
} from '@lostgradient/operative';
import { createMockGenerate } from '@lostgradient/operative/testing';
import { createTool, createToolbox } from 'armorer';
import { describe, expect, it } from 'bun:test';
import { z } from 'zod';

import {
  type AnyRunnableAgent,
  createAgentCatalog,
  type DroppedCodeAgentBehavior,
} from './agent-catalog';
import { AgentFileError, type AgentFileDefinitionInput } from './agent-file';
import type { AgentFileCatalog } from './agent-file-catalog';
import { createVendorCatalog } from './testing/vendor-catalog.test-support';

function agent(name: string) {
  return createAgent({ generate: createMockGenerate([]), name });
}

describe('createAgentCatalog', () => {
  it('preserves definition order in names(), entries(), and query()', () => {
    const catalog = createAgentCatalog({
      writer: agent('writer'),
      researcher: agent('researcher'),
      editor: agent('editor'),
    });

    expect(catalog.names()).toEqual(['writer', 'researcher', 'editor']);
    expect(catalog.entries().map((entry) => entry.name)).toEqual([
      'writer',
      'researcher',
      'editor',
    ]);
    expect(catalog.query(() => true).map((entry) => entry.name)).toEqual([
      'writer',
      'researcher',
      'editor',
    ]);
  });

  it('get() returns the exact agent for a known literal name', () => {
    const writer = agent('writer');
    const catalog = createAgentCatalog({ writer });

    expect(catalog.get('writer')).toBe(writer);
  });

  it('get() throws for an unknown name', () => {
    const catalog = createAgentCatalog({ writer: agent('writer') });

    expect(() => catalog.get('ghost' as never)).toThrow(/Unknown agent "ghost"/);
  });

  it('find() returns the agent for a runtime string name', () => {
    const writer = agent('writer');
    const catalog = createAgentCatalog({ writer });

    const name: string = 'writer';
    expect(catalog.find(name)).toBe(writer);
  });

  it('find() returns undefined for an unknown runtime string name', () => {
    const catalog = createAgentCatalog({ writer: agent('writer') });

    expect(catalog.find('ghost')).toBeUndefined();
  });

  it('has() narrows a known name and rejects an unknown one', () => {
    const catalog = createAgentCatalog({ writer: agent('writer') });

    expect(catalog.has('writer')).toBe(true);
    expect(catalog.has('ghost')).toBe(false);
  });

  it('has() is exact-key, not case-insensitive — a differently-cased name is unknown', () => {
    const catalog = createAgentCatalog({ Writer: agent('Writer') });

    expect(catalog.has('writer')).toBe(false);
    expect(catalog.has('Writer')).toBe(true);
  });

  it('query() applies the predicate over entries in definition order', () => {
    const catalog = createAgentCatalog({
      writer: agent('writer'),
      researcher: agent('researcher'),
      editor: agent('editor'),
    });

    const matches = catalog.query((entry) => entry.name.startsWith('e') || entry.name === 'writer');

    expect(matches.map((entry) => entry.name)).toEqual(['writer', 'editor']);
  });

  it('query() supports a case-insensitive text search via its predicate — the AgentRegistry.query({text}) replacement', () => {
    const catalog = createAgentCatalog({
      Writer: agent('Writer'),
      Researcher: agent('Researcher'),
    });

    const matches = catalog.query((entry) => entry.name.toLowerCase().includes('writ'));

    expect(matches.map((entry) => entry.name)).toEqual(['Writer']);
  });

  it('an empty AgentDefinitions map produces an empty catalog', () => {
    const catalog = createAgentCatalog({});

    expect(catalog.names()).toEqual([]);
    expect(catalog.entries()).toEqual([]);
    expect(catalog.has('anything')).toBe(false);
  });

  it('the returned catalog is frozen — immutable for the bureau lifetime', () => {
    const catalog = createAgentCatalog({ writer: agent('writer') });

    expect(Object.isFrozen(catalog)).toBe(true);
  });

  it('freezes each entry it hands out, not just the outer catalog — entries(), query(), and get()/find() cannot be desynchronized by mutating a returned entry', () => {
    const writer = agent('writer');
    const catalog = createAgentCatalog({ writer });

    const fromEntries = catalog.entries()[0]!;
    const fromQuery = catalog.query(() => true)[0]!;
    expect(Object.isFrozen(fromEntries)).toBe(true);
    expect(Object.isFrozen(fromQuery)).toBe(true);

    expect(() => {
      // @ts-expect-error — `AgentCatalogEntry` is a read-only interface;
      // this is exactly the "ordinary runtime reflection" case being
      // guarded against, not a type-checked call site.
      fromEntries.name = 'renamed';
    }).toThrow(TypeError);

    // The attempted mutation above did not go through — every read surface
    // still agrees with the original definition.
    expect(catalog.names()).toEqual(['writer']);
    expect(catalog.has('writer')).toBe(true);
    expect(catalog.has('renamed')).toBe(false);
    expect(catalog.get('writer')).toBe(writer);
  });
});

describe('createAgentCatalog: generationProfile (AB-64/AB-247/mod-02e)', () => {
  const FIXED_NOW = '2026-09-02T12:00:00.000Z';
  const seedDescriptors = createVendorCatalog({ now: () => FIXED_NOW }).descriptors;
  function requireDescriptor(provider: (typeof seedDescriptors)[number]['provider']) {
    const descriptor = seedDescriptors.find((d) => d.provider === provider);
    if (!descriptor) throw new Error(`expected at least one seed descriptor for ${provider}`);
    return descriptor;
  }

  const anthropicDescriptor = requireDescriptor('anthropic');
  const openAIDescriptor = requireDescriptor('openai');
  const geminiDescriptor = requireDescriptor('gemini');

  function fixedAgent(name: string) {
    return createAgent({
      generate: withBackendDescriptors(createMockGenerate([]), [anthropicDescriptor]),
      name,
    });
  }

  function routedAgent(name: string) {
    return createAgent({
      generate: withBackendDescriptors(createMockGenerate([]), [
        anthropicDescriptor,
        openAIDescriptor,
      ]),
      name,
    });
  }

  function selectableAgent(name: string) {
    return createAgent({
      generate: createMockGenerate([]),
      name,
      allowedCandidates: [{ provider: geminiDescriptor.provider, model: geminiDescriptor.model }],
    });
  }

  function opaqueAgent(name: string) {
    return createAgent({ generate: createMockGenerate([]), name });
  }

  it('exposes the general projection of each mode, stamping projection: general and dropping pricing', () => {
    const catalog = createAgentCatalog({
      fixed: fixedAgent('fixed'),
      routed: routedAgent('routed'),
      selectable: selectableAgent('selectable'),
      opaque: opaqueAgent('opaque'),
    });

    const fixed = catalog.generationProfile('fixed');
    const routed = catalog.generationProfile('routed');
    const selectable = catalog.generationProfile('selectable');
    const opaque = catalog.generationProfile('opaque');

    expect(fixed?.mode).toBe('fixed');
    expect(routed?.mode).toBe('routed');
    expect(selectable?.mode).toBe('selectable');
    expect(opaque?.mode).toBe('opaque');

    for (const profile of [fixed, routed, selectable, opaque]) {
      expect(profile).toBeDefined();
      expect(profile?.projection).toBe('general');
      for (const descriptor of profile?.descriptors ?? []) {
        expect(Object.prototype.hasOwnProperty.call(descriptor, 'pricing')).toBe(false);
      }
    }

    // Descriptor counts survive the catalog read unchanged.
    expect(fixed?.descriptors.length).toBe(1);
    expect(routed?.descriptors.length).toBe(2);
    expect(opaque?.descriptors.length).toBe(0);
  });

  it('reports selector: unavailable for every mode when selectorAvailable is omitted (default false)', () => {
    const catalog = createAgentCatalog({
      fixed: fixedAgent('fixed'),
      routed: routedAgent('routed'),
      selectable: selectableAgent('selectable'),
      opaque: opaqueAgent('opaque'),
    });

    expect(catalog.generationProfile('fixed')?.selector).toBe('unavailable');
    expect(catalog.generationProfile('routed')?.selector).toBe('unavailable');
    expect(catalog.generationProfile('selectable')?.selector).toBe('unavailable');
    expect(catalog.generationProfile('opaque')?.selector).toBe('unavailable');
  });

  it('selectorAvailable: true flips only the selectable agent’s selector to available', () => {
    const catalog = createAgentCatalog(
      {
        fixed: fixedAgent('fixed'),
        routed: routedAgent('routed'),
        selectable: selectableAgent('selectable'),
        opaque: opaqueAgent('opaque'),
      },
      { selectorAvailable: true },
    );

    expect(catalog.generationProfile('fixed')?.selector).toBe('unavailable');
    expect(catalog.generationProfile('routed')?.selector).toBe('unavailable');
    expect(catalog.generationProfile('selectable')?.selector).toBe('available');
    expect(catalog.generationProfile('opaque')?.selector).toBe('unavailable');
  });

  it('returns undefined for a name the catalog does not hold', () => {
    const catalog = createAgentCatalog({ fixed: fixedAgent('fixed') });

    expect(catalog.generationProfile('ghost')).toBeUndefined();
  });

  it('caches the profile: repeated reads for the same name return the identical object by reference', () => {
    const catalog = createAgentCatalog({ fixed: fixedAgent('fixed') });

    const first = catalog.generationProfile('fixed');
    const second = catalog.generationProfile('fixed');

    expect(first).toBe(second);
  });

  it('returns a frozen profile', () => {
    const catalog = createAgentCatalog({ fixed: fixedAgent('fixed') });

    const profile = catalog.generationProfile('fixed');
    expect(profile).toBeDefined();
    expect(Object.isFrozen(profile)).toBe(true);
    expect(Object.isFrozen(profile?.descriptors)).toBe(true);
  });

  it("surfaces an agent's description and skillDescriptors through get() and entries() with the same object identity (COR-1301)", () => {
    const skillDescriptors = [
      { id: 'draft', name: 'Draft', description: 'Drafts articles.', tags: ['writing'] },
    ];
    const writer = createAgent({
      generate: createMockGenerate([]),
      name: 'writer',
      description: 'Writes things.',
      skillDescriptors,
    });
    const catalog = createAgentCatalog({ writer });

    expect(catalog.get('writer')).toBe(writer);
    expect(catalog.get('writer').description).toBe('Writes things.');
    expect(catalog.get('writer').skillDescriptors).toBe(skillDescriptors);
    const [entry] = catalog.entries();
    expect(entry?.agent).toBe(writer);
    expect(entry?.agent.description).toBe('Writes things.');
    expect(entry?.agent.skillDescriptors).toBe(skillDescriptors);
  });
});

describe('a disabled plugin’s code agents (COR-2009)', () => {
  const unavailable = { code: 'plugin-disabled' as const, message: 'Plugin Demo is disabled' };
  /** An agent file catalog that records what `create` is asked to write. */
  function recordingFiles(toolNames: readonly string[]) {
    const created: { id: string; definition: AgentFileDefinitionInput }[] = [];
    const files = {
      list: () => [],
      tools: () => toolNames.map((name) => ({ name })),
      create: async (id: string, definition: AgentFileDefinitionInput) => {
        created.push({ id, definition });
        return { id, hash: 'hash' };
      },
    } as unknown as AgentFileCatalog;
    return { files, created };
  }

  it('lists them after the code agents as unavailable, and never lists one the code map holds', () => {
    const catalog = createAgentCatalog(
      { assistant: agent('assistant'), 'demo:echo': agent('echo') },
      {
        unavailable: [
          {
            id: 'demo:release-helper',
            plugin: 'demo',
            agent: agent('release-helper'),
            unavailable,
            visibility: 'hidden',
          },
          { id: 'demo:echo', plugin: 'demo', agent: agent('echo'), unavailable },
        ],
      },
    );
    expect(catalog.list().map(({ id, state }) => [id, state])).toEqual([
      ['assistant', 'ready'],
      ['demo:echo', 'ready'],
      ['demo:release-helper', 'unavailable'],
    ]);
    expect(catalog.list()[2]).toMatchObject({
      plugin: 'demo',
      unavailable,
      visibility: 'hidden',
      a2a: false,
    });
    expect(catalog.list()[0]).not.toHaveProperty('visibility');
    expect(catalog.find('demo:release-helper')).toBeUndefined();
    expect(catalog.models('demo:release-helper')).toBeUndefined();
  });

  it('copies one with its plugin’s tools named as the catalog holds them and the first catalog model', async () => {
    const descriptors = createVendorCatalog().descriptors;
    const helper = Object.create(agent('tool-runner'), {
      toolNames: { value: ['lookup-order', 'shared-tool'] },
    }) as ReturnType<typeof agent>;
    const { files, created } = recordingFiles(['demo:lookup-order', 'shared-tool']);
    const catalog = createAgentCatalog(
      {},
      {
        files,
        descriptors: () => descriptors,
        unavailable: [{ id: 'demo:tool-runner', plugin: 'demo', agent: helper, unavailable }],
      },
    );
    await catalog.duplicate('demo:tool-runner');
    const first = descriptors.find((row) => row.lifecycle !== 'retired');
    expect(created).toEqual([
      {
        id: 'tool-runner',
        definition: expect.objectContaining({
          name: 'tool-runner',
          model: `${first?.provider}/${first?.model}`,
          tools: ['demo:lookup-order', 'shared-tool'],
          instructions: '',
        }),
      },
    ]);
  });

  it('keeps a tool of the disabled plugin as plugin:tool, and leaves one no plugin contributes as it is (COR-2236)', async () => {
    const descriptors = createVendorCatalog().descriptors;
    const helper = Object.create(agent('tool-runner'), {
      toolNames: { value: ['lookup-order', 'mystery'] },
    }) as ReturnType<typeof agent>;
    const { files, created } = recordingFiles([]);
    const catalog = createAgentCatalog(
      {},
      {
        files,
        descriptors: () => descriptors,
        unavailableTools: ['demo:lookup-order'],
        unavailable: [{ id: 'demo:tool-runner', plugin: 'demo', agent: helper, unavailable }],
      },
    );
    await catalog.duplicate('demo:tool-runner');
    expect(created[0]?.definition.tools).toEqual(['demo:lookup-order', 'mystery']);
  });

  describe('what the copy loses (COR-2231)', () => {
    const refund = createTool({
      name: 'refund',
      description: 'Refunds an order',
      input: z.object({}),
      execute: async () => 'refunded',
    });
    function duplicatorOf(plugin: AnyRunnableAgent) {
      const { files } = recordingFiles(['demo:refund']);
      const withDuplicate = {
        ...files,
        duplicate: async (id: string) => ({ id: id.slice(id.indexOf(':') + 1), hash: 'hash' }),
      } as unknown as AgentFileCatalog;
      return createAgentCatalog(
        {},
        {
          files: withDuplicate,
          descriptors: () => createVendorCatalog().descriptors,
          unavailable: [{ id: 'demo:tool-runner', plugin: 'demo', agent: plugin, unavailable }],
        },
      );
    }

    it('names stopWhen and approvals for an agent that stops on a pending approval over a toolbox of its own', async () => {
      const runner = createAgent({
        name: 'tool-runner',
        generate: createMockGenerate([]),
        toolbox: createToolbox([refund]),
        stopWhen: [stopWhen.pendingApproval(), stopWhen.noToolCalls()],
      });
      const result = await duplicatorOf(runner).duplicate('demo:tool-runner');
      expect(result.dropped).toEqual(expect.arrayContaining(['stopWhen', 'approvals']));
      expect(result.dropped).not.toContain('outputSchema');
      expect(result.dropped).not.toContain('guardrails');
    });

    it('names an output schema and guardrails, and a generate of its own, each only when the agent has it', async () => {
      const structured = createAgent({
        name: 'tool-runner',
        generate: createMockGenerate([]),
        output: z.object({ answer: z.string() }),
        guardrails: false,
      });
      const result = await duplicatorOf(structured).duplicate('demo:tool-runner');
      expect(result.dropped).toEqual(['generate', 'outputSchema', 'guardrails']);
    });

    it('names nothing for a code agent with none of them, and for a copy of a file agent', async () => {
      const plain = withBackendDescriptors(
        createMockGenerate([]),
        createVendorCatalog().descriptors.slice(0, 1),
      );
      const result = await duplicatorOf(
        createAgent({ name: 'tool-runner', generate: plain }),
      ).duplicate('demo:tool-runner');
      expect(result.dropped).toEqual([]);
      const copied = await duplicatorOf(agent('x')).duplicate('demo:file-agent');
      expect(copied).toEqual({ id: 'file-agent', hash: 'hash', dropped: [] });
    });
  });

  describe('what a copy loses, stated before any write (COR-2232)', () => {
    const structured = () =>
      createAgent({
        name: 'tool-runner',
        generate: createMockGenerate([]),
        output: z.object({ answer: z.string() }),
        guardrails: false,
        stopWhen: [stopWhen.noToolCalls()],
      });

    it('answers the same dropped list on the source’s detail as the duplicate result, for a disabled and a running agent', async () => {
      const { files } = recordingFiles([]);
      const catalog = createAgentCatalog(
        { 'demo:running': structured() },
        {
          files: { ...files, detail: async () => undefined } as unknown as AgentFileCatalog,
          descriptors: () => createVendorCatalog().descriptors,
          unavailable: [
            { id: 'demo:tool-runner', plugin: 'demo', agent: structured(), unavailable },
          ],
        },
      );
      const disabled = await catalog.detail('demo:tool-runner');
      const expected: DroppedCodeAgentBehavior[] = [
        'generate',
        'stopWhen',
        'outputSchema',
        'guardrails',
      ];
      expect([...(disabled?.dropped ?? [])]).toEqual(expected);
      const copied = await catalog.duplicate('demo:tool-runner');
      expect(copied.dropped).toEqual(expected);
      const running = await catalog.detail('demo:running');
      expect([...(running?.dropped ?? [])]).toEqual(expected);
    });

    it('answers nothing dropped for a built-in code agent', async () => {
      const catalog = createAgentCatalog({ assistant: structured() });
      const builtIn = await catalog.detail('assistant');
      expect(builtIn?.dropped ?? []).toEqual([]);
    });
  });

  describe('where a copy of a code agent came from (COR-2234)', () => {
    const descriptors = createVendorCatalog().descriptors;
    const helper = () => agent('tool-runner');
    function catalogWith(details: Parameters<typeof createAgentCatalog>[1] = {}) {
      const { files, created } = recordingFiles([]);
      return {
        created,
        catalog: createAgentCatalog(
          {},
          {
            files,
            descriptors: () => descriptors,
            unavailable: [{ id: 'demo:tool-runner', plugin: 'demo', agent: helper(), unavailable }],
            ...details,
          },
        ),
      };
    }

    it('records the version drift pinning compares: the agent’s own, or else its plugin’s', async () => {
      const { catalog, created } = catalogWith({
        details: { 'demo:tool-runner': { plugin: 'demo', version: '2.1.0' } },
      });
      await catalog.duplicate('demo:tool-runner');
      expect(created[0]?.definition.from).toEqual({ agent: 'demo:tool-runner', version: '2.1.0' });
    });

    it('writes no from for a code agent with no version', async () => {
      const { catalog, created } = catalogWith();
      await catalog.duplicate('demo:tool-runner');
      expect(created[0]?.definition.from).toBeUndefined();
    });

    it('answers the version of a code source now, and null when it is not loaded, on the copy’s detail', async () => {
      const { files } = recordingFiles([]);
      const copy = (agentId: string) => ({
        id: 'tool-runner',
        definition: { from: { agent: agentId, version: '1.0.0' } },
      });
      const catalog = createAgentCatalog(
        { 'demo:running': helper() },
        {
          files: {
            ...files,
            detail: async (id: string) =>
              id === 'tool-runner' ? copy('demo:running') : copy('demo:gone'),
          } as unknown as AgentFileCatalog,
          details: { 'demo:running': { plugin: 'demo', version: '2.0.0' } },
        },
      );
      const loaded = await catalog.detail('tool-runner');
      expect(loaded?.fromNow).toBe('2.0.0');
      const gone = await catalog.detail('other');
      expect(gone?.fromNow).toBeNull();
    });
  });

  it('copies one onto the first model whose provider can be called, passing over an unavailable row (COR-2143)', async () => {
    const all = createVendorCatalog().descriptors;
    const unusable = all.find((row) => row.lifecycle !== 'retired');
    const usable = all.find(
      (row) => row.lifecycle !== 'retired' && row.provider !== unusable?.provider,
    );
    expect(unusable).toBeDefined();
    expect(usable).toBeDefined();
    // The provider of the first row has no key saved: the host keeps its rows, marked unavailable.
    const descriptors = all.map((row) =>
      row.provider === unusable?.provider ? { ...row, availability: 'unavailable' as const } : row,
    );
    const { files, created } = recordingFiles([]);
    const catalog = createAgentCatalog(
      {},
      {
        files,
        descriptors: () => descriptors,
        unavailable: [{ id: 'demo:echo', plugin: 'demo', agent: agent('echo'), unavailable }],
      },
    );
    await catalog.duplicate('demo:echo');
    expect(created[0]?.definition.model).toBe(`${usable?.provider}/${usable?.model}`);
  });

  it('refuses a copy, writing nothing, when the agent names no model and the catalog has none', async () => {
    const { files, created } = recordingFiles([]);
    const catalog = createAgentCatalog(
      {},
      {
        files,
        unavailable: [
          {
            id: 'demo:release-helper',
            plugin: 'demo',
            agent: agent('release-helper'),
            unavailable,
          },
        ],
      },
    );
    const refused = await catalog.duplicate('demo:release-helper').then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(refused).toBeInstanceOf(AgentFileError);
    expect(refused).toMatchObject({ code: 'unknown-model' });
    expect(created).toEqual([]);
  });
});

describe('a built-in agent’s override versions (COR-2009)', () => {
  it('stamps a version on the clock the catalog runs on, not the real one', async () => {
    const instant = Date.parse('2026-11-02T15:00:00.000Z');
    const runtime = {
      ...createDefaultRuntimeServices(),
      clock: { now: () => instant, nowISO: () => new Date(instant).toISOString() },
    };
    const catalog = createAgentCatalog({ writer: agent('writer') }, { codeAgentRuns: { runtime } });
    const { hash } = (await catalog.overrides.get('writer'))!;

    await catalog.overrides.save('writer', { limits: { steps: 5 } }, { expectedHash: hash });

    const [version] = await catalog.overrides.versions('writer');
    expect(version?.savedAt).toBe('2026-11-02T15:00:00.000Z');
  });
});

describe('which agents take overrides (COR-2228)', () => {
  const unavailable = { code: 'plugin-disabled' as const, message: 'Plugin Demo is disabled' };
  const catalog = () =>
    createAgentCatalog(
      { writer: agent('writer'), 'demo:echo': agent('echo') },
      {
        unavailable: [
          { id: 'demo:release-helper', plugin: 'demo', agent: agent('release'), unavailable },
        ],
      },
    );

  it('holds the built-in agents and the running plugins’, and not a disabled plugin’s', async () => {
    const { overrides } = catalog();
    expect(overrides.isCodeAgent('writer')).toBe(true);
    expect(overrides.isCodeAgent('demo:echo')).toBe(true);
    expect(overrides.isCodeAgent('demo:release-helper')).toBe(false);
    expect(overrides.ownTools('demo:echo')).toEqual([]);

    const { hash } = (await overrides.get('demo:echo'))!;
    expect(
      await overrides.save('demo:echo', { limits: { steps: 5 } }, { expectedHash: hash }),
    ).toMatchObject({ id: 'demo:echo', version: 1 });
  });

  it('refuses a disabled plugin’s agent as unavailable and writes nothing', async () => {
    const { overrides } = catalog();
    const saved = overrides.save(
      'demo:release-helper',
      { limits: { steps: 5 } },
      { expectedHash: 'x' },
    );
    expect(await saved.catch((error: unknown) => error)).toMatchObject({
      code: 'agent-unavailable',
    });
    expect(await overrides.versions('demo:release-helper')).toEqual([]);
  });

  it('refuses a code agent with no definition resolver as not overridable', async () => {
    const bare = { name: 'bare', run: () => undefined } as never;
    const { overrides } = createAgentCatalog({ bare });
    const saved = overrides.save('bare', { limits: { steps: 5 } }, { expectedHash: 'x' });
    expect(await saved.catch((error: unknown) => error)).toMatchObject({
      code: 'agent-not-overridable',
    });
    expect(await overrides.versions('bare')).toEqual([]);
  });
});
