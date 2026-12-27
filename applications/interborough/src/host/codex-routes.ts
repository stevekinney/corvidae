import type { createCodexHost } from './codex-host.ts';
import { unexpectedJsonRouteFailure } from './json-route-failure.ts';

type Refuse = (request: Request) => Response | undefined;

/** Create host routes for Codex status, installation, and models. */
export function codexRoutes(
  codex: Pick<ReturnType<typeof createCodexHost>, 'status' | 'install' | 'modelChoices'>,
  refuse: Refuse,
  log: ((message: string) => void) | undefined,
) {
  return {
    '/host/codex': {
      GET: async (request: Request) => {
        const refused = refuse(request);
        if (refused !== undefined) return refused;
        try {
          return Response.json(await codex.status(), { headers: { 'cache-control': 'no-store' } });
        } catch {
          return unexpectedJsonRouteFailure({
            log,
            method: 'GET',
            route: '/host/codex',
            message: 'Could not check the Codex setup.',
          });
        }
      },
    },
    '/host/codex/models': {
      GET: async (request: Request) => {
        const refused = refuse(request);
        if (refused !== undefined) return refused;
        try {
          return Response.json(await codex.modelChoices(), {
            headers: { 'cache-control': 'no-store' },
          });
        } catch {
          return unexpectedJsonRouteFailure({
            log,
            method: 'GET',
            route: '/host/codex/models',
            message: 'Could not read the models available in Codex.',
          });
        }
      },
    },
    '/host/codex/install': {
      POST: async (request: Request) => {
        const refused = refuse(request);
        if (refused !== undefined) return refused;
        try {
          const setup = await codex.status();
          if (!setup.available) {
            const message = 'reason' in setup ? setup.reason : undefined;
            return Response.json(
              { error: 'locked', reason: 'deployment', message },
              { status: 403 },
            );
          }
          await codex.install();
          return Response.json(await codex.status());
        } catch {
          return unexpectedJsonRouteFailure({
            log,
            method: 'POST',
            route: '/host/codex/install',
            message: 'Could not install the pinned Codex release.',
          });
        }
      },
    },
  };
}
