import { SemanticEventSchema } from '@lostgradient/backchannel/semantic-events';
import { expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  createRegenerationProofAgent,
  REMEMBER_APPROVAL_AGENT,
} from '../../../tests/e2e/regeneration-proof-agent.ts';
import { startHost, type Host } from '../host.ts';
import { loadDeploymentOptions } from '../serve.ts';

const threadId = 'remember-proof';

async function streamChat(host: Host, additional: Record<string, unknown> = {}): Promise<string> {
  const response = await fetch(
    new URL(`/bureau/ag-ui/agents/${REMEMBER_APPROVAL_AGENT}/run`, host.url),
    {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'text/event-stream' },
      body: JSON.stringify({
        threadId,
        runId: `run-${crypto.randomUUID()}`,
        messages: [{ id: 'synthetic-user-message', role: 'user', content: 'Refund order-1001' }],
        tools: [],
        context: [],
        state: {},
        forwardedProps: {},
        ...additional,
      }),
    },
  );
  expect(response.status).toBe(200);
  return response.text();
}

test.each([false, true])(
  'the on-changes fixture runs after a remembered approval with semantic events enabled = %s',
  async (enabled) => {
    const scratch = await mkdtemp(join(tmpdir(), 'interborough-chat-observations-'));
    let host: Host | undefined;
    try {
      const observations = join(scratch, 'observations.jsonl');
      const configuration = join(scratch, 'configuration.mjs');
      await Bun.write(
        configuration,
        `import { appendFile } from 'node:fs/promises';
      export default ({ createSemanticEventExporter }) => ({
        chatSemanticEventExporter: createSemanticEventExporter({
          write: (observation) => appendFile(${JSON.stringify(observations)}, JSON.stringify(observation) + '\\n'),
        }),
      });`,
      );
      const deployment = await loadDeploymentOptions(
        enabled ? { INTERBOROUGH_HOST_CONFIGURATION: configuration } : {},
      );
      const exporter = deployment.chatSemanticEventExporter;
      const home = join(scratch, 'home');
      host = await startHost({
        ...deployment,
        environment: { INTERBOROUGH_HOME: home },
        buildDirectory: home,
        port: 0,
        directoryWatch: false,
        plugins: [],
        log() {},
        extraAgents: { agents: createRegenerationProofAgent() },
      });
      try {
        const first = await streamChat(host);
        expect(first).toContain('"type":"interrupt"');
        expect(first).toContain('(mode: on-mutation)');
        const interrupt = /"interrupts":\[\{"id":"([^"]+)"/.exec(first)?.[1];
        if (interrupt === undefined) throw new Error('The Chat did not pause for approval.');
        const approved = await streamChat(host, {
          messages: [],
          resume: [
            {
              interruptId: interrupt,
              status: 'resolved',
              payload: { decision: 'approve', remember: true },
            },
          ],
        });
        expect(approved).toContain('The fixture value was recorded.');
        expect(approved).toContain('"remembered":true');
        if (!enabled) {
          expect(await Bun.file(observations).exists()).toBe(false);
          return;
        }
        if (exporter === undefined)
          throw new Error('The deployment did not configure the exporter.');
        await exporter.flush();
        const output = await Bun.file(observations).text();
        const events = output
          .trimEnd()
          .split('\n')
          .map((line) => {
            const observation: { kind: unknown; event: unknown } = JSON.parse(line);
            expect(observation.kind).toBe('event');
            return SemanticEventSchema.parse(observation.event);
          });
        const scope = host.workspaceId;
        expect(events.length).toBeGreaterThan(0);
        expect(
          events.every(
            ({ identity, phase }) =>
              identity.run?.scope === scope &&
              identity.session?.id === threadId &&
              phase === 'provisional',
          ),
        ).toBe(true);
        expect(events).toContainEqual(
          expect.objectContaining({
            kind: 'tool',
            observation: { name: 'redacted', outcome: 'paused' },
          }),
        );
        expect(events).toContainEqual(
          expect.objectContaining({
            kind: 'model',
            observation: { provider: 'redacted', model: 'redacted', outcome: 'succeeded' },
          }),
        );
        expect(new Set(events.map(({ identity }) => identity.run?.id)).size).toBe(2);
        expect(output).not.toContain('Refund order-1001');
        expect(output).not.toContain('The fixture value was recorded.');
      } finally {
        exporter?.close();
      }
    } finally {
      await host?.close();
      await rm(scratch, { recursive: true, force: true });
    }
  },
);
