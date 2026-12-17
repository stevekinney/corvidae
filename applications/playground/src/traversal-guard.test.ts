import { describe, expect, it } from 'bun:test';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { allowedSourceRoots, isInsideRoots, resolveSafePath } from './traversal-guard.ts';

describe('resolveSafePath', () => {
  const baseDir = join(tmpdir(), 'traversal-guard-fixture');

  it('resolves a plain filename inside the base directory', () => {
    expect(resolveSafePath(baseDir, 'foo.css')).toBe(join(baseDir, 'foo.css'));
  });

  it('rejects a leading ".." segment', () => {
    expect(resolveSafePath(baseDir, '../secret.css')).toBeNull();
  });

  it('accepts a filename that merely contains ".." as a substring', () => {
    // 'foo..css' has no '..' path *segment* — the whole thing is one
    // filename. A naive `requestedPath.includes('..')` check rejects it
    // anyway, even though it can't escape baseDir.
    expect(resolveSafePath(baseDir, 'foo..css')).toBe(join(baseDir, 'foo..css'));
  });

  it('rejects an absolute path', () => {
    expect(resolveSafePath(baseDir, '/etc/passwd')).toBeNull();
  });

  it('rejects an empty path', () => {
    expect(resolveSafePath(baseDir, '')).toBeNull();
  });

  it('rejects nested ".." segments, not just a single leading one', () => {
    // Every segment is checked, not just the first, so a '..' buried in the
    // middle of the path is caught too. This is a regression guard for the
    // per-segment filter itself — the join()+relative() check below it
    // exists as defense-in-depth against a future regression in that
    // filter, but on POSIX join() can't produce a path outside baseDir once
    // every '..' segment is already rejected here, so this input (like any
    // input the segment filter correctly rejects) never reaches that second
    // check.
    expect(resolveSafePath(baseDir, 'foo/../../secret.css')).toBeNull();
  });

  it('rejects a backslash-disguised ".." segment', () => {
    // node:path.join() is platform-specific: on POSIX '\' is just an
    // ordinary filename character, but on win32 it's a path separator. A
    // '/'-only segment splitter sees 'foo/..\..\secret.css' as two
    // harmless-looking segments ('foo' and a filename that merely
    // *contains* backslashes) and lets it through — but win32's join()
    // would walk 'foo' -> '..' (back to baseDir) -> '..' (above baseDir),
    // landing outside baseDir. Reject backslash-containing segments
    // regardless of host OS, not just when the host happens to be POSIX.
    expect(resolveSafePath(baseDir, 'foo/..\\..\\secret.css')).toBeNull();
  });
  it('rejects a path containing a NUL byte instead of passing it to the filesystem', () => {
    const nulPath = 'tokens' + String.fromCharCode(0) + '.css';
    expect(resolveSafePath(baseDir, nulPath)).toBeNull();
  });
});

describe('allowedSourceRoots and isInsideRoots', () => {
  const workspaceRoot = join(import.meta.dir, '..', '..', '..');
  const corePackageRoot = join(workspaceRoot, 'components', 'core');
  const roots = allowedSourceRoots(corePackageRoot);

  it('names the source roots of Cinder and of each components workspace it depends on', () => {
    expect(roots).toContain(realpathSync(join(corePackageRoot, 'src')));
    expect(roots).toContain(realpathSync(join(workspaceRoot, 'components', 'tokens', 'src')));
    expect(roots).toContain(realpathSync(join(workspaceRoot, 'components', 'foundation', 'src')));
    // A root outside `components/` (a package, a testing workspace) is never served from.
    for (const root of roots) expect(root.startsWith(join(workspaceRoot, 'components'))).toBe(true);
  });

  it('accepts a file under an allowed root, reached through node_modules or directly', () => {
    // Cinder's `styles/index.css` imports the token stylesheet by package specifier; resolve it
    // from that stylesheet's directory, as a bundler does.
    const stylesDirectory = join(corePackageRoot, 'src', 'styles');
    const tokenImport = readFileSync(join(stylesDirectory, 'index.css'), 'utf8').match(
      /@import\s+'([^']+\/tokens\.css)'/,
    );
    if (tokenImport?.[1] === undefined) throw new Error('index.css imports no token stylesheet.');
    const viaSpecifier = Bun.resolveSync(tokenImport[1], stylesDirectory);
    expect(isInsideRoots(roots, viaSpecifier)).toBe(true);
    expect(isInsideRoots(roots, join(corePackageRoot, 'src', 'styles', 'index.css'))).toBe(true);
  });

  it('rejects a file outside every allowed root', () => {
    expect(isInsideRoots(roots, join(corePackageRoot, 'package.json'))).toBe(false);
    expect(isInsideRoots(roots, join(workspaceRoot, 'package.json'))).toBe(false);
    expect(isInsideRoots(roots, join(corePackageRoot, 'src', 'styles', 'missing.css'))).toBe(false);
  });

  it('rejects a symlink inside a root whose target lies outside it', () => {
    const scratch = mkdtempSync(join(tmpdir(), 'traversal-guard-symlink-'));
    try {
      const root = join(scratch, 'src');
      mkdirSync(root);
      writeFileSync(join(scratch, 'secret.css'), 'a {}');
      symlinkSync(join(scratch, 'secret.css'), join(root, 'link.css'));
      writeFileSync(join(root, 'plain.css'), 'a {}');
      const allowed = [realpathSync(root)];
      expect(isInsideRoots(allowed, join(root, 'plain.css'))).toBe(true);
      expect(isInsideRoots(allowed, join(root, 'link.css'))).toBe(false);
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  });
});
