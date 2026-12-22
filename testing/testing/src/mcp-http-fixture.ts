import { cp, mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

/** Stage the dependency-free MCP HTTP entry for both installed consumer tests. */
export async function stageMcpHttpFixture(packageDirectory: string, stagedPackage: string) {
  const packageManifest = await Bun.file(join(packageDirectory, 'package.json')).json();
  const httpEntry = packageManifest.exports['./http'];
  if (typeof httpEntry !== 'string' || !httpEntry.startsWith('./src/'))
    throw new Error('The MCP HTTP export must name a source file');
  const stagedEntry = join(stagedPackage, httpEntry);
  await mkdir(dirname(stagedEntry), { recursive: true });
  for (const source of [httpEntry, './src/admission.ts', './src/admission-store.ts']) {
    await cp(join(packageDirectory, source), join(stagedPackage, source));
  }
  await writeFile(
    join(stagedPackage, 'package.json'),
    JSON.stringify({
      name: packageManifest.name,
      version: packageManifest.version,
      private: packageManifest.private,
      type: packageManifest.type,
      exports: { './http': httpEntry },
      sideEffects: packageManifest.sideEffects,
    }),
  );
  return { packageManifest, httpEntry };
}
