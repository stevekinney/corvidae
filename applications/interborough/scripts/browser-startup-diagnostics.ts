import type { BuildInfo } from '../src/host/build-info.ts';

/** Reports browser startup identity and unfinished fixtures even when Playwright stops the server. */
export function browserStartupDiagnostics(
  source: BuildInfo,
  urls: { readonly main: string; readonly showcase: string },
  write: (line: string) => void,
  now = () => performance.now(),
) {
  const started = now();
  const pending = new Set([
    'application-built',
    'main-host-and-fleet-ready',
    'bureau-ready',
    'journey-ready',
    'first-run-ready',
    'connect-ready',
    'showcase-ready',
    'plugin-pages-ready',
    'chat-sharing-ready',
  ]);
  const identity = `revision=${source.commit}${source.changes === '' ? '' : ` changes=${source.changes}`} main=${urls.main} showcase=${urls.showcase}`;
  let latest = 'initializing';
  let showcaseStep: string | undefined;
  const elapsed = () => `${Math.round(now() - started)}ms`;
  write(`[e2e startup] ${identity}\n`);
  return {
    phase(name: string) {
      latest = name;
      if (name.startsWith('showcase: ')) showcaseStep = name;
      pending.delete(name === 'application-build-verified' ? 'application-built' : name);
      write(`[e2e startup] ${name} ${elapsed()}\n`);
    },
    interrupted(reason: string) {
      const showcase =
        pending.has('showcase-ready') && showcaseStep !== undefined ? `; ${showcaseStep}` : '';
      write(
        `[e2e startup] ${reason} before readiness after ${elapsed()}; ${identity}; latest=${latest}; awaiting=${[...pending].join(', ')}${showcase}\n`,
      );
    },
  };
}
