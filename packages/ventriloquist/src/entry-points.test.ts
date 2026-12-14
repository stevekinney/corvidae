import { describe, expect, test } from 'bun:test';
import { join } from 'node:path';

import * as neutralEntry from './index.ts';

const packageRoot = join(import.meta.dir, '..');

describe('package entry points', () => {
  test('declare the neutral, Bun, and WebSocket entries as source files that exist', async () => {
    const manifest: { exports: Record<string, string> } = await Bun.file(
      join(packageRoot, 'package.json'),
    ).json();
    expect(manifest.exports).toEqual({
      '.': './src/index.ts',
      './conformance': './src/conformance.ts',
      './bun': './src/bun/index.ts',
      './websocket': './src/websocket/index.ts',
    });
    for (const target of Object.values(manifest.exports)) {
      expect(await Bun.file(join(packageRoot, target)).exists(), target).toBe(true);
    }
  });

  test('every entry loads, and each exposes only its own surface', async () => {
    expect(Object.keys(await import('./bun/index.ts')).toSorted()).toEqual([
      'ProcessStartFailure',
      'SUPPORTED_HOST_ARCHITECTURES',
      'SUPPORTED_HOST_PLATFORMS',
      'createByteOutputSource',
      'createPipeProcess',
      'createPtyProcess',
      'isSupportedHost',
    ]);
    expect(Object.keys(await import('./conformance.ts')).toSorted()).toEqual([
      'CHECKPOINT_DESCRIPTOR_FIXTURE',
      'CONFORMANCE_RULES',
      'FULL_RECORD_FIXTURE',
      'PRE_USAGE_RECORD_FIXTURE',
      'checkCompatibility',
      'checkEnvironmentVerifier',
      'checkInterruption',
      'checkProcessBackend',
      'checkSessionRecordStore',
      'describeCompatibility',
      'describeEnvironmentVerifier',
      'describeInterruption',
      'describeProcessBackend',
      'describeSessionRecordStore',
    ]);
    expect(Object.keys(await import('./websocket/index.ts')).toSorted()).toEqual([
      'WEBSOCKET_LIMIT_RANGES',
      'canonicalizeOrigin',
      'createBunProcessFactory',
      'createOriginPolicy',
      'createTerminalWebSocketServer',
      'decideTransport',
      'forwardedSchemeIsSecure',
      'isLoopbackAddress',
      'isLoopbackListener',
      'isSendableCloseCode',
      'normalizeAddress',
      'serveTerminalWebSocket',
    ]);
    expect(Object.keys(neutralEntry).toSorted()).toEqual(
      [
        'ATTACHMENT_ERROR_CODES',
        'BINARY_FRAME_HEADER_BYTES',
        'CHECKPOINT_DESCRIPTOR_VERSION',
        'CLOSE_CAUSES',
        'CORE_ENFORCED_LIMITS',
        'CORPUS',
        'ClientEndpoint',
        'DEFAULT_SESSION_BUDGETS',
        'FAILURE_CLOSE_CODES',
        'FAILURE_TABLE',
        'FRAME_PAYLOAD_BYTES_RANGE',
        'HostEndpoint',
        'MAXIMUM_ARTIFACT_REFERENCES',
        'MAXIMUM_ARTIFACT_REFERENCE_BYTES',
        'MAXIMUM_CLEANUP_STEPS',
        'MAXIMUM_ENVIRONMENT_REF_BYTES',
        'MAXIMUM_FRAME_PAYLOAD_BYTES',
        'MAXIMUM_MOUNTS',
        'MAXIMUM_MOUNT_PATH_LENGTH',
        'MAXIMUM_QUEUED_OPERATIONS',
        'MAXIMUM_SEQUENCE',
        'MAXIMUM_STEP_NAME_LENGTH',
        'MAXIMUM_TERMINAL_DIMENSION',
        'MESSAGE_KIND_DIRECTIONS',
        'MINIMUM_FRAME_PAYLOAD_BYTES',
        'MINIMUM_TERMINAL_DIMENSION',
        'ManualClock',
        'MemorySessionRecordStore',
        'OPERATION_FAILURE_CODES',
        'PARTITION_SEED',
        'PROTOCOL_VERSION',
        'QUEUED_OPERATIONS_RANGE',
        'REQUIRED_CORPUS_FIXTURE_IDS',
        'RESOURCE_LIMIT_NAMES',
        'ResourceDeclarationError',
        'SEEDED_PARTITION_COUNT',
        'SESSION_BUDGET_RANGES',
        'SESSION_RECORD_VERSION',
        'SUPPLEMENTARY_CORPUS_FIXTURE_IDS',
        'Session',
        'SessionConnection',
        'SessionRecordError',
        'SessionSlot',
        'byteByByteChunks',
        'channelsForMode',
        'closeCodeForFailure',
        'createDeferred',
        'createFixtureTransport',
        'createRandom',
        'createScriptedBackend',
        'createScriptedIterable',
        'createScriptedStream',
        'createScriptedSubscription',
        'decodeFrame',
        'deriveSessionFate',
        'describeFailure',
        'encodeFrame',
        'encodeUtf8',
        'holdsQuarantine',
        'isValidSequence',
        'parseArtifactReferences',
        'parseCheckpointDescriptor',
        'parseCleanupAttestation',
        'parseCleanupSteps',
        'parseEnvironmentRef',
        'parseExecutionKey',
        'parseMounts',
        'parseProcessIdentity',
        'parseResourceLimits',
        'parseSessionClosed',
        'parseSessionRecord',
        'parseSessionStarted',
        'partitionAt',
        'resolveSessionBudgets',
        'seededPartitions',
        'systemClock',
        'twoChunkSplits',
        'utf8ByteLength',
        'validateCapabilities',
      ].toSorted(),
    );
  });
});
