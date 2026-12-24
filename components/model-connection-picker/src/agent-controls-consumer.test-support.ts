/**
 * The Svelte consumer `agent-controls-install.integration.test.ts` writes outside the repository. It
 * imports every control from the installed package's exports, server-renders them under Node,
 * hydrates them in a browser and type-checks them. Every account, model and Worker is made up.
 */

/** The interactive and the read-only hosted view of each control, rendered by server and client. */
function application(packageName: string): string {
  return `<script lang="ts">
  import {
    ModelConnectionPicker,
    defaultModelConnectionPickerCopy,
    type ModelConnectionPresentation,
    type ModelConnectionSelected,
  } from '${packageName}';
  import {
    UsageBreakdown,
    defaultUsageBreakdownCopy,
    type UsageRecord,
  } from '${packageName}/usage';
  import {
    WorkerList,
    defaultWorkerListCopy,
    type WorkerPresentation,
  } from '${packageName}/workers';

  const connections: ModelConnectionPresentation[] = [
    {
      id: 'connection-first',
      providerName: 'OpenAI',
      accountLabel: 'work@example.com',
      status: { kind: 'connected' },
      models: [
        { id: 'first/one', label: 'Model one' },
        { id: 'first/two', label: 'Model two' },
      ],
      actions: [{ id: 'manage', label: 'Manage' }],
    },
    {
      id: 'connection-long',
      providerName: 'A provider with a remarkably long display name that has to wrap',
      accountLabel: 'averyveryveryveryveryveryveryveryveryverylongaccountname@example.com',
      status: { kind: 'refresh-failed', failure: 'unreachable' },
      models: [
        {
          id: 'long/model',
          label: 'an-exceptionally-long-model-identifier-without-any-break-opportunities-2026',
        },
      ],
    },
    {
      id: 'connection-pending',
      providerName: 'ChatGPT',
      accountLabel: 'ChatGPT plan',
      status: { kind: 'pending' },
      models: [],
    },
  ];
  const workers: WorkerPresentation[] = [
    {
      id: 'worker-studio',
      name: 'Studio desktop',
      status: 'connected',
      eligibility: { kind: 'eligible' },
      location: { kind: 'this-computer' },
      lastSeenAt: Date.UTC(2026, 0, 12, 9, 0),
      capabilities: [{ id: 'shell', label: 'Shell' }],
      actions: [{ id: 'drain', label: 'Drain' }],
    },
    {
      id: 'worker-build-server',
      name: 'aBuildServerWithAnExceptionallyLongNameThatHasNoBreakOpportunities2026',
      status: 'connected',
      eligibility: { kind: 'eligible' },
      location: { kind: 'own-server' },
      capabilities: [],
    },
    { id: 'worker-old', name: 'Old laptop', status: 'revoked', location: { kind: 'unknown' } },
  ];
  const usage: UsageRecord = {
    billing: 'plan',
    runtime: 'local',
    model: 'an-exceptionally-long-model-identifier-without-any-break-opportunities-2026',
    tokens: {
      input: { quality: 'provider-reported', value: '18250' },
      output: { quality: 'unknown' },
    },
    charge: { kind: 'covered-by-plan' },
  };

  let selected = $state<ModelConnectionSelected>({
    connectionId: 'connection-first',
    modelId: 'first/one',
  });
  let selectedWorkerId = $state('worker-studio');
  let events = $state<string[]>([]);
</script>

<main>
  <section data-host="interactive">
    <ModelConnectionPicker
      label="Model connections"
      {connections}
      {selected}
      onSelect={(selection) => {
        selected = selection;
        events.push(\`model \${selection.modelId}\`);
      }}
      onAction={(connectionId, actionId) => events.push(\`connection \${connectionId} \${actionId}\`)}
    />
    <WorkerList
      label="Workers"
      {workers}
      {selectedWorkerId}
      onSelect={(workerId) => {
        selectedWorkerId = workerId;
        events.push(\`worker \${workerId}\`);
      }}
      onAction={(workerId, actionId) => events.push(\`action \${workerId} \${actionId}\`)}
    />
  </section>
  <section data-host="read-only">
    <ModelConnectionPicker
      label="Hosted model connections"
      {connections}
      selected={{ connectionId: 'connection-first', modelId: 'first/one' }}
      copy={{ readOnly: defaultModelConnectionPickerCopy.readOnly }}
    />
    <WorkerList label="Hosted Workers" {workers} selectedWorkerId="worker-studio" />
    <UsageBreakdown label="Reply usage" {usage} timeZone="UTC" />
    <UsageBreakdown label="Loading usage" status="loading" />
    <UsageBreakdown label="Failed usage" status="failed" />
  </section>
  <output data-testid="events">{events.join('; ')}</output>
  <p data-testid="copy">
    {defaultWorkerListCopy.emptyTitle} / {defaultUsageBreakdownCopy.statusUnknown}
  </p>
</main>
`;
}

/** Fails the type-check when an installed declaration is missing or has widened to `any`. */
function declarations(packageName: string): string {
  return `import type { ComponentProps } from 'svelte';
import { ModelConnectionPicker, type ModelConnectionPickerProps } from '${packageName}';
import { UsageBreakdown, type UsageBreakdownProps } from '${packageName}/usage';
import { WorkerList, type WorkerListProps } from '${packageName}/workers';

// @ts-expect-error the picker takes its connections
export const picker: ModelConnectionPickerProps = { label: 'Models' };
// @ts-expect-error the list takes its Workers
export const list: WorkerListProps = { label: 'Workers' };
// @ts-expect-error loading usage takes no figures
export const usage: UsageBreakdownProps = { label: 'Usage', status: 'loading', usage: {} };
// @ts-expect-error a component's label is text
export const pickerLabel: ComponentProps<typeof ModelConnectionPicker>['label'] = 1;
// @ts-expect-error a component's label is text
export const listLabel: ComponentProps<typeof WorkerList>['label'] = 1;
// @ts-expect-error a component's label is text
export const usageLabel: ComponentProps<typeof UsageBreakdown>['label'] = 1;
`;
}

// Compiles the application for the server and renders it, with no DOM and no bundler: the packages
// resolve by their `default` condition, which is what a plain Node server loads.
const serverScript = `import { writeFile, readFile } from 'node:fs/promises';
import { compile } from 'svelte/compiler';
import { render } from 'svelte/server';

const source = await readFile('App.svelte', 'utf8');
const compiled = compile(source, { filename: 'App.svelte', generate: 'server' });
await writeFile('App.server.mjs', compiled.js.code);
const { default: App } = await import('./App.server.mjs');
const { body } = render(App);
if (typeof globalThis.window !== 'undefined' || typeof globalThis.document !== 'undefined') {
  throw new Error('Importing the package made a browser global');
}
await writeFile('server.html', body);
`;

const buildScript = `import { svelte } from '@sveltejs/vite-plugin-svelte';
import { build } from 'vite';

await build({
  configFile: false,
  logLevel: 'error',
  plugins: [svelte({ configFile: false })],
  build: {
    outDir: 'build',
    rollupOptions: {
      input: 'client.ts',
      output: { entryFileNames: 'client.js', assetFileNames: '[name][extname]' },
    },
  },
});
`;

// Counts the server's elements before hydrating, so a hydration that drew its own instead shows.
const clientScript = `import '@lostgradient/cinder/styles';
import { hydrate } from 'svelte';
import App from './App.svelte';

const target = document.getElementById('app')!;
const rendered = [...target.querySelectorAll('*')];
hydrate(App, { target });
Object.assign(window, {
  hydration: {
    rendered: rendered.length,
    replaced: rendered.filter((element) => !element.isConnected).length,
  },
});
`;

const typescriptConfiguration = {
  compilerOptions: {
    strict: true,
    skipLibCheck: false,
    noEmit: true,
    target: 'es2023',
    module: 'esnext',
    moduleResolution: 'bundler',
    customConditions: ['svelte', 'browser'],
    allowImportingTsExtensions: true,
    // Cinder's Shiki dependency declares `Symbol.dispose`.
    lib: ['es2023', 'esnext.disposable', 'dom', 'dom.iterable'],
    types: ['svelte', 'vite/client'],
  },
  include: ['App.svelte', 'client.ts', 'declarations.ts'],
};

/** Every file of the consumer's own source, by name. */
export function consumerSources(packageName: string): Record<string, string> {
  return {
    'App.svelte': application(packageName),
    'declarations.ts': declarations(packageName),
    'client.ts': clientScript,
    'server.mjs': serverScript,
    'build.mjs': buildScript,
    'tsconfig.json': JSON.stringify(typescriptConfiguration, undefined, 2),
  };
}
