import { mkdir } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve as resolvePath, sep } from 'node:path';

/** One function of a script, as the Chrome DevTools Protocol's `Profiler` domain reports it. */
type FunctionCoverage = {
  functionName: string;
  ranges: readonly { startOffset: number; endOffset: number; count: number }[];
};

/** One script of `Profiler.getBestEffortCoverage`. */
export type ScriptCoverage = {
  scriptId: string;
  url: string;
  functions: readonly FunctionCoverage[];
};

type Inspector = {
  send(method: string, parameters?: Record<string, unknown>): Promise<unknown>;
  close(): void;
};

type InspectorTarget = { id: string; webSocketDebuggerUrl: string };

type InspectorMessage = { id?: number; result?: unknown; error?: { message: string } };

/** The calls awaiting an answer, by id. A call leaves the table when it is answered. */
export function createCallTable(): {
  add(handler: (message: InspectorMessage) => void): number;
  settle(message: InspectorMessage): void;
  readonly size: number;
} {
  let identifier = 0;
  const pending = new Map<number, (message: InspectorMessage) => void>();
  return {
    add(handler) {
      identifier += 1;
      pending.set(identifier, handler);
      return identifier;
    },
    settle(message) {
      if (message.id === undefined) return;
      const handler = pending.get(message.id);
      pending.delete(message.id);
      handler?.(message);
    },
    get size() {
      return pending.size;
    },
  };
}

/** Connect to one inspector target of a running workerd, such as `core:user:test-worker`. */
export async function openInspector(inspectorUrl: URL, targetId: string): Promise<Inspector> {
  const response = await fetch(`http://${inspectorUrl.host}/json`);
  const targets = (await response.json()) as InspectorTarget[];
  const target = targets.find(({ id }) => id === targetId);
  if (target === undefined) {
    throw new Error(
      `The workerd inspector has no target ${targetId}; it has ${targets.map(({ id }) => id).join(', ')}`,
    );
  }
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise<void>((resolve, reject) => {
    socket.addEventListener('open', () => resolve(), { once: true });
    socket.addEventListener('error', () => reject(new Error('The workerd inspector refused')), {
      once: true,
    });
  });
  const calls = createCallTable();
  socket.addEventListener('message', (event) => {
    calls.settle(JSON.parse(String(event.data)) as InspectorMessage);
  });
  return {
    send: (method, parameters = {}) =>
      new Promise((resolve, reject) => {
        const identifier = calls.add((message) =>
          message.error === undefined
            ? resolve(message.result)
            : reject(new Error(`${method}: ${message.error.message}`)),
        );
        socket.send(JSON.stringify({ id: identifier, method, params: parameters }));
      }),
    close: () => socket.close(),
  };
}

/**
 * Read the function-level coverage of a running Worker. workerd intercepts V8's `Profiler`
 * domain, so `Profiler.takePreciseCoverage` is unavailable; `Profiler.getBestEffortCoverage`
 * answers with each function V8 has compiled, and with its call count.
 */
export async function readBestEffortCoverage(
  inspectorUrl: URL,
  workerName: string,
): Promise<readonly ScriptCoverage[]> {
  const inspector = await openInspector(inspectorUrl, `core:user:${workerName}`);
  try {
    const answer = (await inspector.send('Profiler.getBestEffortCoverage')) as {
      result: ScriptCoverage[];
    };
    return answer.result;
  } finally {
    inspector.close();
  }
}

type SourceMapPayload = { sources: readonly (string | null)[]; mappings: string };

/** One mapped token: its offset in the generated script, and the source line it came from. */
type Segment = { offset: number; source: string; line: number };

const BASE64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

function decodeMappings(script: string, payload: SourceMapPayload): Segment[] {
  const lineStarts = [0];
  for (let index = script.indexOf('\n'); index !== -1; index = script.indexOf('\n', index + 1)) {
    lineStarts.push(index + 1);
  }
  const segments: Segment[] = [];
  let source = 0;
  let line = 0;
  let column = 0;
  const lines = payload.mappings.split(';');
  for (let generatedLine = 0; generatedLine < lines.length; generatedLine += 1) {
    column = 0;
    for (const text of lines[generatedLine]!.split(',')) {
      if (text === '') continue;
      const fields: number[] = [];
      let value = 0;
      let shift = 0;
      for (const character of text) {
        const digit = BASE64.indexOf(character);
        value += (digit & 31) << shift;
        if ((digit & 32) === 0) {
          fields.push(value & 1 ? -(value >> 1) : value >> 1);
          value = 0;
          shift = 0;
        } else {
          shift += 5;
        }
      }
      column += fields[0]!;
      if (fields.length < 4) continue;
      source += fields[1]!;
      line += fields[2]!;
      const sourcePath = payload.sources[source];
      const start = lineStarts[generatedLine];
      if (sourcePath === null || sourcePath === undefined || start === undefined) continue;
      segments.push({ offset: start + column, source: sourcePath, line: line + 1 });
    }
  }
  return segments;
}

type Range = { start: number; end: number; count: number };

/** The ranges of every function in a script, outermost first, so each nests inside the last. */
function rangesOf(script: ScriptCoverage): Range[] {
  return script.functions
    .flatMap(({ ranges }) =>
      ranges.map(({ startOffset, endOffset, count }) => ({
        start: startOffset,
        end: endOffset,
        count,
      })),
    )
    .toSorted((left, right) => left.start - right.start || right.end - left.end);
}

/** The scripts that hold the bundle: the one whose root range spans the whole generated text. */
function bundleCoverage(
  scripts: readonly ScriptCoverage[],
  bundle: string,
): ScriptCoverage | undefined {
  return scripts.find(
    ({ functions }) =>
      functions[0]?.ranges[0] !== undefined &&
      functions[0].ranges[0].endOffset >= bundle.length - 1 &&
      functions[0].ranges[0].startOffset === 0,
  );
}

export type LineHits = Map<string, Map<number, number>>;

/**
 * Turn function-level coverage of a bundle into line hits for the source files it came from. A
 * token's count is the count of the innermost function that holds it, and a line takes the
 * highest count among its tokens. A function V8 never compiled is not listed and gets no lines.
 */
export function lineHitsOf(
  bundle: string,
  payload: SourceMapPayload,
  scripts: readonly ScriptCoverage[],
): LineHits {
  const script = bundleCoverage(scripts, bundle);
  const hits: LineHits = new Map();
  if (script === undefined) return hits;
  const ranges = rangesOf(script);
  const open: Range[] = [];
  let next = 0;
  for (const segment of decodeMappings(bundle, payload)) {
    while (next < ranges.length && ranges[next]!.start <= segment.offset) {
      const range = ranges[next]!;
      while (open.length > 0 && open[open.length - 1]!.end <= range.start) open.pop();
      open.push(range);
      next += 1;
    }
    while (open.length > 0 && open[open.length - 1]!.end <= segment.offset) open.pop();
    const innermost = open[open.length - 1];
    if (innermost === undefined) continue;
    const lines = hits.get(segment.source) ?? new Map<number, number>();
    hits.set(segment.source, lines);
    lines.set(segment.line, Math.max(lines.get(segment.line) ?? 0, innermost.count));
  }
  return hits;
}

/** Add each file's line hits in `other` to `hits`, summing the counts of a line both hold. */
export function mergeLineHits(hits: LineHits, other: LineHits): LineHits {
  for (const [source, lines] of other) {
    const merged = hits.get(source) ?? new Map<number, number>();
    hits.set(source, merged);
    for (const [line, count] of lines) merged.set(line, (merged.get(line) ?? 0) + count);
  }
  return hits;
}

/**
 * The host test file's path relative to the working directory, with `/` as `__`, as an LCOV name.
 * A hash of the absolute path leads it, so two workspaces that share one coverage directory and
 * hold a file at the same relative path do not overwrite each other's report.
 */
export function coverageFileName(hostFile: string, workingDirectory: string): string {
  const path = relative(workingDirectory, hostFile);
  const hash = new Bun.CryptoHasher('sha256')
    .update(resolvePath(hostFile))
    .digest('hex')
    .slice(0, 8);
  return `${hash}__${path.split(sep).join('__')}.lcov.info`;
}

/** The directory the variable names: absolute, or relative to the working directory. */
export function coverageDirectory(
  value: string | undefined,
  workingDirectory: string,
): string | undefined {
  if (value === undefined || value === '') return undefined;
  return isAbsolute(value) ? value : resolvePath(workingDirectory, value);
}

/**
 * Render line hits as LCOV. A source that is a dependency, or one of the runner's own modules, is
 * left out. `SF:` paths are relative to the working directory, as Bun's own reporter writes them.
 */
export function lcovOf(
  hits: LineHits,
  workingDirectory: string,
  excluded: readonly string[],
): string {
  const records: string[] = [];
  for (const [source, lines] of [...hits].toSorted(([left], [right]) =>
    left.localeCompare(right),
  )) {
    const sourcePath = source.replace(/^file:\/\//, '');
    // A scheme names a module that is not a file: `node:assert`, or the generated entry.
    if (/^[a-z][a-z0-9+.-]*:/.test(sourcePath)) continue;
    const absolute = resolvePath(workingDirectory, sourcePath);
    if (absolute.split(sep).includes('node_modules')) continue;
    if (excluded.some((path) => absolute === path || absolute.startsWith(`${path}${sep}`))) {
      continue;
    }
    const sorted = [...lines].toSorted(([left], [right]) => left - right);
    records.push(
      [
        'TN:',
        `SF:${relative(workingDirectory, absolute)}`,
        ...sorted.map(([line, count]) => `DA:${line},${count}`),
        `LF:${sorted.length}`,
        `LH:${sorted.filter(([, count]) => count > 0).length}`,
        'end_of_record',
      ].join('\n'),
    );
  }
  return records.length === 0 ? '' : `${records.join('\n')}\n`;
}

/** Write one LCOV file into `directory`, creating it first. */
export async function writeCoverageFile(
  directory: string,
  hostFile: string,
  workingDirectory: string,
  lcov: string,
): Promise<string> {
  const file = join(directory, coverageFileName(hostFile, workingDirectory));
  await mkdir(dirname(file), { recursive: true });
  await Bun.write(file, lcov);
  return file;
}
