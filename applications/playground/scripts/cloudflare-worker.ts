import vercelConfiguration from '../vercel.json';
import { headersFor, parseStaticHostConfiguration, staticRedirect } from './static-host-policy.ts';

type Environment = {
  ASSETS: { fetch(request: Request): Promise<Response> };
};

// During the migration both hosts use the same redirects and response headers.
const configuration = parseStaticHostConfiguration(vercelConfiguration);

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
