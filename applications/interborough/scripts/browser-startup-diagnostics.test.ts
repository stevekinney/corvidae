import { expect, test } from 'bun:test';

import { browserStartupDiagnostics } from './browser-startup-diagnostics.ts';

test.each(['application-built', 'application-build-verified'])(
  'identifies the checkout, both fixtures, and the unfinished showcase step after %s',
  (buildReadyPhase) => {
    const lines: string[] = [];
    let now = 0;
    const diagnostics = browserStartupDiagnostics(
      { commit: 'abc123', changes: 'fixture-edit' },
      { main: 'http://127.0.0.1:7399', showcase: 'http://127.0.0.1:7405' },
      (line) => void lines.push(line),
      () => now,
    );
    diagnostics.phase(buildReadyPhase);
    diagnostics.phase('showcase: daily summary');
    diagnostics.phase('connect-ready');
    now = 120_000;
    diagnostics.interrupted('SIGTERM');
    expect(lines[0]).toContain(
      'revision=abc123 changes=fixture-edit main=http://127.0.0.1:7399 showcase=http://127.0.0.1:7405',
    );
    expect(lines.at(-1)).toContain('SIGTERM before readiness after 120000ms');
    expect(lines.at(-1)).toContain('latest=connect-ready');
    const awaiting = lines.at(-1)?.split('awaiting=')[1];
    expect(awaiting).toContain('showcase-ready');
    expect(awaiting).toContain('showcase: daily summary');
    expect(awaiting).not.toContain('application-built');
    expect(awaiting).not.toContain('connect-ready');
  },
);
