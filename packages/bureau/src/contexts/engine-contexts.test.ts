import { describe, expect, it } from 'bun:test';

import { rejectionOf } from '@lostgradient/testing/promise-outcome';

import type { SessionSummary } from '@lostgradient/operative';

import type { BureauContexts } from '../bureau-types/contexts';
import type { AgentExecutionContexts } from '../weft-execution-driver';
import { routeEngineContexts } from './engine-contexts';

function summary(id: string, updatedAt: string): SessionSummary {
  return {
    id,
    agentName: 'agent',
    title: null,
    lastMessagePreview: null,
    owner: 'owner',
    parentContextId: null,
    forkedFromMessageId: null,
    messageCount: 0,
    createdAt: updatedAt,
    updatedAt,
    metadata: {},
  };
}

/** A context service that records each call it receives and answers with its own name. */
function recording<T extends object>(name: string, calls: string[]): T {
  return new Proxy({} as T, {
    get: (_target, property) =>
      property === 'owns'
        ? (id: string) => id.startsWith('engine-')
        : async (...args: unknown[]) => {
            calls.push(`${name}.${String(property)}`);
            if (property === 'list') {
              const options = args[0] as { limit?: number; offset?: number };
              const rows =
                name === 'weft'
                  ? [
                      summary('weft-a', '2026-01-03T00:00:00Z'),
                      summary('weft-b', '2026-01-01T00:00:00Z'),
                    ]
                  : [summary('engine-a', '2026-01-02T00:00:00Z')];
              expect(options.offset).toBe(0);
              return rows.slice(0, options.limit);
            }
            return name;
          },
  });
}

describe('routeEngineContexts', () => {
  it('serves an engine context from the engine and never from Weft', async () => {
    const calls: string[] = [];
    const contexts = routeEngineContexts(
      recording<BureauContexts>('weft', calls),
      recording<AgentExecutionContexts>('engine', calls),
    );
    expect(await contexts.get('engine-1')).toBe('engine' as never);
    expect(await contexts.rename('engine-1', 'title')).toBe('engine' as never);
    expect(await contexts.delete('engine-1')).toBe('engine' as never);
    expect(await contexts.get('weft-1')).toBe('weft' as never);
    expect(await rejectionOf(contexts.steer('engine-1', {} as never))).toMatchObject({
      code: 'UNSUPPORTED_CAPABILITY',
    });
    expect(() => contexts.subscribeEvents('engine-1', () => undefined)).toThrow(
      'contexts.subscribeEvents',
    );
    expect(calls).toEqual(['engine.get', 'engine.rename', 'engine.delete', 'weft.get']);
  });

  it('merges both listings, then orders and pages them together', async () => {
    const calls: string[] = [];
    const contexts = routeEngineContexts(
      recording<BureauContexts>('weft', calls),
      recording<AgentExecutionContexts>('engine', calls),
    );
    const page = await contexts.list({ offset: 1, limit: 2 });
    expect(page.map(({ id }) => id)).toEqual(['engine-a', 'weft-b']);
  });
});
