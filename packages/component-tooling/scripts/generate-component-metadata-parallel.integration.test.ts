import { spawnWithHangGuard } from '@lostgradient/testing/hang-guard';
import { expect, test } from 'bun:test';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

async function failedGeneration() {
  const root = await mkdtemp(join(tmpdir(), 'metadata-worker-failure-'));
  const component = join(root, 'src/components/broken');
  const old = join(root, '.metadata/sentinel');
  await mkdir(component, { recursive: true });
  await mkdir(join(root, '.metadata'), { recursive: true });
  await writeFile(
    join(root, 'package.json'),
    JSON.stringify({ name: '@lostgradient/fixture', components: ['broken'] }),
  );
  await writeFile(join(component, 'broken.svelte'), '<div></div>');
  await writeFile(join(component, 'broken.types.ts'), 'export const notProps = true;');
  await writeFile(old, 'previous metadata');
  try {
    const child = spawnWithHangGuard(
      [
        process.execPath,
        join(import.meta.dir, 'generate-component-artifacts.ts'),
        '--package-root',
        root,
      ],
      { stdout: 'pipe', stderr: 'pipe' },
    );
    const [exit, stderr] = await Promise.all([
      child.exited,
      new Response(child.stderr).text(),
      new Response(child.stdout).text(),
    ]);
    return { exit, stderr, previous: await readFile(old, 'utf8') };
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

const failure = await failedGeneration();
async function successfulGeneration(names: string[]) {
  const root = await mkdtemp(join(tmpdir(), 'metadata-workers-success-'));
  try {
    await writeFile(join(root, 'package.json'), JSON.stringify({ name: '@lostgradient/fixture' }));
    const components = [];
    for (const name of names) {
      const directory = join(root, name);
      await mkdir(directory, { recursive: true });
      await writeFile(
        join(directory, `${name}.types.ts`),
        `export interface ${name[0]!.toUpperCase() + name.slice(1)}Props { label: string }`,
      );
      if (name === 'alpha') {
        await writeFile(
          join(directory, `${name}.svelte`),
          '<script>let { label } = $props();</script>',
        );
      }
      components.push({ directory, name });
    }
    const modulePath = join(import.meta.dir, 'generate-component-metadata-parallel.ts');
    const source = `import { generateComponentMetadataInWorkers } from ${JSON.stringify(modulePath)};
      import { readdirSync } from 'node:fs';
      const spawn = Bun.spawn; const children = [];
      Bun.spawn = (...args) => { const child = spawn(...args); children.push(child); return child; };
      const before = readdirSync(${JSON.stringify(root)});
      const results = await generateComponentMetadataInWorkers(${JSON.stringify(components)});
      console.log(JSON.stringify({ results, count: children.length, settled: children.every(child => child.exitCode !== null || child.signalCode !== null), before, after: readdirSync(${JSON.stringify(root)}) }));`;
    const child = spawnWithHangGuard([process.execPath, '-e', source], {
      stdout: 'pipe',
      stderr: 'pipe',
      env: { ...process.env, TMPDIR: root },
    });
    const [exit, stdout, stderr] = await Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ]);
    return { exit, stdout, stderr };
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}
const empty = await successfulGeneration([]);
const singleton = await successfulGeneration(['alpha']);
const success = await successfulGeneration(['alpha', 'beta']);
const odd = await successfulGeneration(['alpha', 'beta', 'gamma']);

async function siblingFailure() {
  const root = await mkdtemp(join(tmpdir(), 'metadata-workers-sibling-'));
  try {
    await writeFile(join(root, 'broken.types.ts'), 'export const notProps = true;');
    const components = [
      { directory: root, name: 'broken' },
      { directory: root, name: 'alpha' },
    ];
    const modulePath = join(import.meta.dir, 'generate-component-metadata-parallel.ts');
    const source = `import { generateComponentMetadataInWorkers } from ${JSON.stringify(modulePath)};
      import { existsSync } from 'node:fs'; import { dirname } from 'node:path';
      const spawn = Bun.spawn; const children = []; const paths = []; let kills = 0;
      Bun.spawn = (...args) => { paths.push(args[0][4]);
        if (children.length === 1) args[0] = [process.execPath, '-e', 'await Bun.stdin.stream().getReader().read()'];
        const child = spawn(...args); children.push(child);
        return new Proxy(child, { get(target, key) { if (key === 'kill') return (...values) => { kills++; return target.kill(...values); }; const value = Reflect.get(target, key, target); return typeof value === 'function' ? value.bind(target) : value; } }); };
      let error = ''; try { await generateComponentMetadataInWorkers(${JSON.stringify(components)}); } catch (caught) { error = String(caught); }
      console.log(JSON.stringify({ error, count: children.length, kills, settled: children.every(child => child.exitCode !== null || child.signalCode !== null), cleaned: paths.every(path => !existsSync(dirname(path))) }));`;
    const child = spawnWithHangGuard([process.execPath, '-e', source], {
      stdout: 'pipe',
      stderr: 'pipe',
    });
    const [exit, stdout, stderr] = await Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ]);
    return { exit, stdout, stderr };
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}
const sibling = await siblingFailure();
/** Two real workers each return well over a megabyte, which a piped stdout lost in CI. */
async function largeGeneration() {
  const root = await mkdtemp(join(tmpdir(), 'metadata-workers-large-'));
  try {
    const properties = Array.from(
      { length: 400 },
      (_, index) =>
        `  /** Property ${index} with a Café description. ${'long '.repeat(20)} */\n  p${index}?: string;`,
    ).join('\n');
    const components = Array.from({ length: 40 }, (_, index) => ({
      directory: root,
      name: `c${index}`,
    }));
    for (const { name } of components) {
      await writeFile(
        join(root, `${name}.types.ts`),
        `export interface ${name.toUpperCase()}Props {\n${properties}\n}`,
      );
    }
    const modulePath = join(import.meta.dir, 'generate-component-metadata-parallel.ts');
    const source = `import { generateComponentMetadataInWorkers } from ${JSON.stringify(modulePath)}; const results = await generateComponentMetadataInWorkers(${JSON.stringify(components)}); console.log(results.length, JSON.stringify(results).length);`;
    const child = spawnWithHangGuard([process.execPath, '-e', source], {
      stdout: 'pipe',
      stderr: 'pipe',
    });
    const [exit, stdout, stderr] = await Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ]);
    return { exit, stdout, stderr };
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}
const large = await largeGeneration();
async function interruptedGeneration() {
  const root = await mkdtemp(join(tmpdir(), 'metadata-workers-interruption-'));
  let child: ReturnType<typeof spawnWithHangGuard<'ignore', 'pipe', 'pipe'>> | undefined;
  try {
    await writeFile(join(root, 'alpha.types.ts'), 'export interface AlphaProps { label: string }');
    const components = Array.from({ length: 200 }, () => ({ directory: root, name: 'alpha' }));
    const modulePath = join(import.meta.dir, 'generate-component-metadata-parallel.ts');
    const source = `import { generateComponentMetadataInWorkers } from ${JSON.stringify(modulePath)}; const pending = generateComponentMetadataInWorkers(${JSON.stringify(components)}); console.log('started'); await pending;`;
    child = spawnWithHangGuard([process.execPath, '-e', source], {
      stdout: 'pipe',
      stderr: 'pipe',
      env: { ...process.env, TMPDIR: root },
    });
    const reader = child.stdout.getReader();
    const first = await reader.read();
    if (!new TextDecoder().decode(first.value).includes('started'))
      throw new Error('Parent did not start workers');
    const table = spawnWithHangGuard(['ps', '-eo', 'pid=,ppid='], {
      stdout: 'pipe',
      stderr: 'pipe',
    });
    const [tableExit, tableText] = await Promise.all([
      table.exited,
      new Response(table.stdout).text(),
      new Response(table.stderr).text(),
    ]);
    if (tableExit !== 0) throw new Error('Could not inspect owned workers');
    const parentPid = child.pid;
    const workers = tableText
      .trim()
      .split('\n')
      .map((line) => line.trim().split(/\s+/).map(Number))
      .filter(([, parent]) => parent === parentPid)
      .map(([pid]) => pid!);
    child.kill('SIGTERM');
    const [exit, stderr] = await Promise.all([child.exited, new Response(child.stderr).text()]);
    const remaining = spawnWithHangGuard(['ps', '-p', workers.join(','), '-o', 'pid='], {
      stdout: 'pipe',
      stderr: 'pipe',
    });
    const [remainingExit, remainingText] = await Promise.all([
      remaining.exited,
      new Response(remaining.stdout).text(),
      new Response(remaining.stderr).text(),
    ]);
    return { workers, exit, stderr, remainingExit, remainingText, files: await readdir(root) };
  } finally {
    if (child !== undefined && child.exitCode === null && child.signalCode === null) {
      child.kill('SIGTERM');
      await child.exited;
    }
    await rm(root, { recursive: true, force: true });
  }
}
const interruption = await interruptedGeneration();

test('a failed worker reports its error and leaves previous metadata untouched', () => {
  expect(failure.exit).not.toBe(0);
  expect(failure.stderr).toContain('broken.types.ts');
  expect(failure.stderr).toContain('BrokenProps');
  expect(failure.previous).toBe('previous metadata');
});
test('workers return prepared component facts', () => {
  const output = JSON.parse(success.stdout);
  expect(output.results[0].facts.playground.importPath).toBe('@lostgradient/fixture');
  expect(output.results[0].facts.bindings[0].name).toBe('label');
  expect(output.results[1].facts).toBeNull();
});
test('two real workers return the complete component set in order', () => {
  expect(success.exit).toBe(0);
  expect(success.stderr).toBe('');
  const output = JSON.parse(success.stdout);
  expect(output.count).toBe(2);
  expect(output.settled).toBe(true);
  expect(output.results.map(({ name }: { name: string }) => name)).toEqual(['alpha', 'beta']);
});
test('singleton and uneven batches return the complete set in order', () => {
  for (const [result, names, count] of [
    [empty, [], 0],
    [singleton, ['alpha'], 1],
    [odd, ['alpha', 'beta', 'gamma'], 2],
  ] as const) {
    expect(result.exit).toBe(0);
    expect(result.stderr).toBe('');
    const output = JSON.parse(result.stdout);
    expect(output.count).toBe(count);
    expect(output.settled).toBe(true);
    expect(output.before).toEqual(output.after);
    expect(output.results.map(({ name }: { name: string }) => name)).toEqual(names);
  }
});
test('a worker failure cancels and drains its sibling before cleanup', () => {
  expect(sibling.exit).toBe(0);
  expect(sibling.stderr).toContain('broken.types.ts');
  expect(sibling.stderr).toContain('BrokenProps');
  expect(JSON.parse(sibling.stdout)).toEqual({
    error: 'Error: Component metadata worker exited 1',
    count: 2,
    kills: 1,
    settled: true,
    cleaned: true,
  });
});
test('two real workers return a multi-megabyte payload intact', () => {
  expect(large.stderr).toBe('');
  expect(large.exit).toBe(0);
  const [count, size] = large.stdout.trim().split(' ').map(Number);
  expect(count).toBe(40);
  expect(size).toBeGreaterThan(1_000_000);
});
test('interrupting the generator stops both owned workers', () => {
  expect(interruption.workers).toHaveLength(2);
  expect(interruption.exit).not.toBe(0);
  expect(interruption.remainingText.trim()).toBe('');
  expect(interruption.remainingExit).not.toBe(0);
  expect(interruption.files).toEqual(['alpha.types.ts']);
});
