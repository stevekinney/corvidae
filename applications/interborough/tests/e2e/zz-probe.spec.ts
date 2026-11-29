/** Temporary probe: what makes the fitted phone Storage table slow to load. Never merged. */
import { E2E_SHOWCASE_URL } from './e2e-constants.ts';
import { expect, test } from './fixtures.ts';

test.use({ baseURL: E2E_SHOWCASE_URL });

type Frame = { functionName?: string; url?: string; lineNumber?: number; columnNumber?: number };
type TraceEvent = {
  name?: string;
  ph?: string;
  id?: string;
  args?: {
    data?: {
      cpuProfile?: { nodes?: { id: number; parent?: number; callFrame?: Frame }[]; samples?: number[] };
      timeDeltas?: number[];
    };
  };
};

type Hot = { micros: number; chain: Frame[] };

function hottest(buffer: Buffer): Hot[] {
  const events = (JSON.parse(buffer.toString('utf8')) as { traceEvents: TraceEvent[] })
    .traceEvents;
  const frames = new Map<string, { parent?: number; frame: Frame }>();
  const self = new Map<string, number>();
  for (const event of events) {
    if (event.name !== 'ProfileChunk') continue;
    const profile = event.args?.data?.cpuProfile;
    for (const node of profile?.nodes ?? []) {
      frames.set(`${event.id}:${node.id}`, {
        ...(node.parent === undefined ? {} : { parent: node.parent }),
        frame: node.callFrame ?? {},
      });
    }
    const deltas = event.args?.data?.timeDeltas ?? [];
    (profile?.samples ?? []).forEach((sample, index) => {
      const key = `${event.id}:${sample}`;
      self.set(key, (self.get(key) ?? 0) + (deltas[index] ?? 0));
    });
  }
  return [...self.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 4)
    .map(([key, micros]) => {
      const chain: Frame[] = [];
      const id = key.split(':')[0];
      let current = frames.get(key);
      for (let depth = 0; current && depth < 7; depth += 1) {
        chain.push(current.frame);
        current = current.parent === undefined ? undefined : frames.get(`${id}:${current.parent}`);
      }
      return { micros, chain };
    });
}

test('probe storage cold load at 375', async ({ page, browser }) => {
  await page.setViewportSize({ width: 375, height: 900 });
  await browser.startTracing(page, {
    categories: ['devtools.timeline', 'disabled-by-default-v8.cpu_profiler'],
  });
  await page.goto('/health/storage');
  await expect(page.locator('main tbody tr[data-cinder-row-id]').first()).toBeVisible();
  const trace = await browser.stopTracing();
  const sources = new Map<string, string>();
  const report: string[] = [];
  for (const hot of hottest(trace)) {
    report.push(`SELF ${Math.round(hot.micros / 1000)}ms`);
    for (const frame of hot.chain) {
      const url = frame.url ?? '';
      let slice = '';
      if (url.startsWith('http')) {
        if (!sources.has(url)) sources.set(url, await (await page.request.get(url)).text());
        const text = sources.get(url) ?? '';
        const lines = text.split('\n');
        const line = lines[frame.lineNumber ?? 0] ?? '';
        const column = frame.columnNumber ?? 0;
        slice = line.slice(Math.max(0, column - 20), column + 260).replace(/\s+/g, ' ');
      }
      report.push(
        `  ${frame.functionName || '(anon)'} ${url.split('/').slice(-1)[0]}:${String(frame.lineNumber)}:${String(frame.columnNumber)} => ${slice}`,
      );
    }
  }
  throw new Error(`PROBE\n${report.join('\n')}`);
});
