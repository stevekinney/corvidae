import apiKeySettings from '../packages/api-key-settings/package.json';
import armorer from '../packages/armorer/package.json';
import backchannelMcp from '../packages/backchannel-mcp/package.json';
import backchannelSvelte from '../packages/backchannel-svelte/package.json';
import backchannel from '../packages/backchannel/package.json';
import billing from '../packages/billing/package.json';
import bungalow from '../packages/bungalow/package.json';
import bureauSdk from '../packages/bureau-sdk/package.json';
import chatgptSignIn from '../packages/chatgpt-sign-in/package.json';
import codexAppServer from '../packages/codex-app-server/package.json';
import connectedApps from '../packages/connected-apps/package.json';
import conversationalist from '../packages/conversationalist/package.json';
import credentials from '../packages/credentials/package.json';
import cryptography from '../packages/cryptography/package.json';
import hoard from '../packages/hoard/package.json';
import mcp from '../packages/mcp/package.json';
import modelConnections from '../packages/model-connections/package.json';
import operativeAnthropic from '../packages/operative-anthropic/package.json';
import operativeCodex from '../packages/operative-codex/package.json';
import operativeGemini from '../packages/operative-gemini/package.json';
import operativeOpenai from '../packages/operative-openai/package.json';
import operativeOpenrouter from '../packages/operative-openrouter/package.json';
import operative from '../packages/operative/package.json';
import storageCloudflare from '../packages/storage-cloudflare/package.json';
import storageD1 from '../packages/storage-d1/package.json';
import storagePostgres from '../packages/storage-postgres/package.json';
import storage from '../packages/storage/package.json';
import velveteen from '../packages/velveteen/package.json';
import webPush from '../packages/web-push/package.json';
import workerHost from '../packages/worker-host/package.json';
import workerdTesting from '../testing/workerd/package.json';

export const libraryManifests = {
  'api-key-settings': apiKeySettings,
  armorer,
  backchannel,
  billing,
  'backchannel-mcp': backchannelMcp,
  'backchannel-svelte': backchannelSvelte,
  bungalow,
  'bureau-sdk': bureauSdk,
  'chatgpt-sign-in': chatgptSignIn,
  'codex-app-server': codexAppServer,
  'connected-apps': connectedApps,
  conversationalist,
  credentials,
  cryptography,
  hoard,
  mcp,
  'model-connections': modelConnections,
  operative,
  'operative-anthropic': operativeAnthropic,
  'operative-codex': operativeCodex,
  'operative-gemini': operativeGemini,
  'operative-openai': operativeOpenai,
  'operative-openrouter': operativeOpenrouter,
  storage,
  'storage-cloudflare': storageCloudflare,
  'storage-d1': storageD1,
  'storage-postgres': storagePostgres,
  velveteen,
  'web-push': webPush,
  'worker-host': workerHost,
  'workerd-testing': workerdTesting,
};

// Workspace manifests expose the imports used in Corvidae. npm also exposes
// the documented entry points of the previously published libraries.
export const releaseEntries = {
  hoard: hoard.exports,
  bungalow: bungalow.exports,
  'bureau-sdk': {
    '.': bureauSdk.exports['.'],
    './fetch': bureauSdk.exports['./fetch'],
    './reviews': bureauSdk.exports['./reviews'],
  },
  'chatgpt-sign-in': chatgptSignIn.exports,
  'codex-app-server': codexAppServer.exports,
  operative: operative.exports,
  'operative-anthropic': operativeAnthropic.exports,
  'operative-codex': operativeCodex.exports,
  'operative-gemini': operativeGemini.exports,
  'operative-openai': operativeOpenai.exports,
  'operative-openrouter': operativeOpenrouter.exports,
  'workerd-testing': workerdTesting.exports,
  credentials: credentials.exports,
  cryptography: cryptography.exports,
  'web-push': webPush.exports,
  // `./weft` needs the optional Weft peer; the root entry never reaches it.
  'worker-host': workerHost.exports,
  billing: billing.exports,
  // `./testing` stays in the workspace: it imports bun:test and the private testing workspace.
  // `./worker-testing` imports neither, so a consumer can run it against its own host.
  backchannel: {
    '.': backchannel.exports['.'],
    './client': backchannel.exports['./client'],
    './generator': backchannel.exports['./generator'],
    './internals': backchannel.exports['./internals'],
    './semantic-events': backchannel.exports['./semantic-events'],
    './semantic-events-v2': backchannel.exports['./semantic-events-v2'],
    './worker-contracts': backchannel.exports['./worker-contracts'],
    './worker-testing': backchannel.exports['./worker-testing'],
    './accounting': backchannel.exports['./accounting'],
    './accounting-testing': backchannel.exports['./accounting-testing'],
  },
  // `./provider` is a Svelte component with a hand-written declaration, so the manifest's
  // condition object stays as it is.
  'backchannel-svelte': backchannelSvelte.exports,
  'backchannel-mcp': backchannelMcp.exports,
  mcp: mcp.exports,
  // The `./testing` and `./credential-store/testing` entries stay in the workspace for now: an entry
  // is easy to add later and breaking to remove.
  'model-connections': {
    '.': modelConnections.exports['.'],
    './chatgpt-account': modelConnections.exports['./chatgpt-account'],
    './credential-store': modelConnections.exports['./credential-store'],
    './sign-in-store': modelConnections.exports['./sign-in-store'],
  },
  // The settings packages publish every manifest entry. Their `./ui` entries are Svelte components
  // with hand-written declarations, so the condition objects stay as they are.
  'api-key-settings': apiKeySettings.exports,
  'connected-apps': connectedApps.exports,
  // Velveteen ships its TypeScript source: its build reads the client sources by path.
  velveteen: velveteen.exports,
  // The `./testing` subpaths stay in the workspace: they import bun:test and the private
  // testing workspace, which a published package cannot depend on.
  storage: { '.': storage.exports['.'], './sql': storage.exports['./sql'] },
  'storage-cloudflare': storageCloudflare.exports,
  'storage-d1': storageD1.exports,
  'storage-postgres': storagePostgres.exports,
  armorer: {
    './mcp': './src/integrations/mcp/index.ts',
    './core': './src/core/index.ts',
    './lazy': './src/create-tool.ts',
    './test': './src/test/index.ts',
    './query': './src/query/index.ts',
    './tools': './src/tools/index.ts',
    './inspect': './src/inspect/index.ts',
    './openapi': './src/integrations/openapi/index.ts',
    './registry': './src/core/registry/index.ts',
    './utilities': './src/utilities/index.ts',
    './middleware': './src/middleware/index.ts',
    './truncation': './src/truncation/index.ts',
    './idempotency': './src/idempotency/index.ts',
    './adapters/gemini': './src/adapters/gemini/index.ts',
    './adapters/openai': './src/adapters/openai/index.ts',
    './instrumentation': './src/instrumentation/index.ts',
    './adapters/anthropic': './src/adapters/anthropic/index.ts',
    './adapters/open-ai/agents': './src/adapters/open-ai/agents/index.ts',
    ...armorer.exports,
  },
  conversationalist: {
    './sort': './src/sort/index.ts',
    './test': './src/test/index.ts',
    './export': './src/export/index.ts',
    './context': './src/context.ts',
    './history': './src/history.ts',
    './message': './src/utilities/message.ts',
    './schemas': './src/schemas.ts',
    './markdown': './src/markdown/index.ts',
    './redaction': './src/plugins/pii-redaction.ts',
    './streaming': './src/streaming.ts',
    './utilities': './src/utilities/index.ts',
    './projection': './src/projection.ts',
    './versioning': './src/versioning/index.ts',
    './composition': './src/composition/index.ts',
    './conversation': './src/conversation/index.ts',
    './adapters/gemini': './src/adapters/gemini/index.ts',
    './adapters/openai': './src/adapters/openai/index.ts',
    './adapters/anthropic': './src/adapters/anthropic/index.ts',
    ...conversationalist.exports,
  },
};
