import staticHostConfiguration from '../static-host.json';
import { headersFor, parseStaticHostConfiguration, staticRedirect } from './static-host-policy.ts';

type Environment = {
  ASSETS: { fetch(request: Request): Promise<Response> };
};

// The Worker and the local static server share one routing file and parser.
const configuration = parseStaticHostConfiguration(staticHostConfiguration);

export default {
  async fetch(request: Request, env: Environment): Promise<Response> {
    const url = new URL(request.url);
    const redirect = staticRedirect(configuration, url);
    if (redirect !== undefined) return redirect;

    const asset = await env.ASSETS.fetch(request);
    const response = new Response(asset.body, asset);
    for (const [name, value] of headersFor(configuration, url.pathname)) {
      response.headers.set(name, value);
    }
    return response;
  },
};
