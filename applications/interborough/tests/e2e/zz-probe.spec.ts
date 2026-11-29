/** Temporary probe: what makes the fitted phone Storage table slow to load. Never merged. */
import { E2E_SHOWCASE_URL } from './e2e-constants.ts';
import { expect, test } from './fixtures.ts';

test.use({ baseURL: E2E_SHOWCASE_URL });

type TraceEvent = {
  name?: string;
  ph?: string;
  dur?: number;
  id?: string;
  args?: {
    elementCount?: number;
    data?: {
      functionName?: string;
      url?: string;
      cpuProfile?: {
        nodes?: { id: number; callFrame: { functionName: string; url: string; lineNumber: number } }[];
        samples?: number[];
      };
      timeDeltas?: number[];
    };
  };
};

function summarize(buffer: Buffer): unknown {
  const events = (JSON.parse(buffer.toString('utf8')) as { traceEvents: TraceEvent[] })
    .traceEvents;
  const byName = new Map<string, { count: number; micros: number; elements: number }>();
  for (const event of events) {
    if (event.ph !== 'X' || event.dur === undefined || event.name === undefined) continue;
    const entry = byName.get(event.name) ?? { count: 0, micros: 0, elements: 0 };
    entry.count += 1;
    entry.micros += event.dur;
    entry.elements += event.args?.elementCount ?? 0;
    byName.set(event.name, entry);
  }
  const events_ = [...byName.entries()]
    .sort((a, b) => b[1].micros - a[1].micros)
    .slice(0, 14)
    .map(
      ([name, v]) =>
        `${name}: n=${v.count} ms=${Math.round(v.micros / 1000)} elements=${v.elements}`,
    );
  const nodes = new Map<string, string>();
  const self = new Map<string, number>();
  for (const event of events) {
    if (event.name !== 'ProfileChunk') continue;
    const profile = event.args?.data?.cpuProfile;
    for (const node of profile?.nodes ?? []) {
      const frame = node.callFrame;
      nodes.set(
        `${event.id}:${node.id}`,
        `${frame?.functionName || '(anonymous)'} ${(frame?.url ?? '').split('/').slice(-2).join('/')}:${String(frame?.lineNumber)}`,
      );
    }
    const deltas = event.args?.data?.timeDeltas ?? [];
    (profile?.samples ?? []).forEach((sample, index) => {
      const label = nodes.get(`${event.id}:${sample}`) ?? `node ${sample}`;
      self.set(label, (self.get(label) ?? 0) + (deltas[index] ?? 0));
    });
  }
  const functions = [...self.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 16)
    .map(([label, micros]) => `${Math.round(micros / 1000)}ms ${label}`);
  return { events_, functions };
}

for (const width of [375]) {
  test(`probe storage cold load at ${width}`, async ({ page, browser }) => {
    await page.setViewportSize({ width, height: 900 });
    await browser.startTracing(page, {
      categories: [
        'devtools.timeline',
        'disabled-by-default-devtools.timeline',
        'disabled-by-default-v8.cpu_profiler',
      ],
    });
    const started = Date.now();
    await page.goto('/health/storage');
    await expect(page.locator('main tbody tr[data-cinder-row-id]').first()).toBeVisible();
    const elapsed = Date.now() - started;
    const trace = await browser.stopTracing();
    throw new Error(`PROBE ${width} ${elapsed}ms ${JSON.stringify(summarize(trace))}`);
  });
}
