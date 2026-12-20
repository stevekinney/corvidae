<script lang="ts">
  import { default as PayloadInspector } from '@lostgradient/payload-inspector/components/payload-inspector/index.ts';

  const payload = {
    userId: 'u_8f2a3b',
    action: 'checkout',
    cart: {
      items: [
        { id: 'p_001', name: 'Widget', qty: 2, price: 19.99 },
        { id: 'p_002', name: 'Gadget', qty: 1, price: 49.95 },
      ],
      total: 89.93,
    },
    timestamp: '2026-06-11T14:22:00Z',
    flags: { guestCheckout: false, promoApplied: true },
  };

  // A run's input inside the envelope the engine stores it in: the Fields view lays out the input
  // with the envelope's keys in JSON only, and the JSON view shows the stored envelope. Drawn only
  // behind a query parameter, so the default fixture's baselines stay as they are.
  const envelope = new URLSearchParams(globalThis.location.search).get('envelope') === '1';
  // Three cards holding a payload that chooses the inline layout, drawn only behind
  // `?summaryWrap=1` so the default fixture's baselines stay as they are.
  const summaryWrap = new URLSearchParams(globalThis.location.search).has('summaryWrap');
  const summaryPayload = { url: 's3://media-uploads/resized/42.webp', width: 640, height: 480 };
  const stored = {
    kind: 'schedule',
    scheduleId: 'release-notes-digest',
    input: { branch: 'main' },
    workspaceAuthority: { workspaceId: 'workspace-1', actorId: 'alice' },
  };
</script>

<PayloadInspector value={payload} label="Checkout payload" />

{#if envelope}
  <div data-testid="payload-envelope" class="payload-envelope-layout">
    <PayloadInspector
      value={stored}
      fieldsValue={{
        branch: 'main',
        kind: stored.kind,
        scheduleId: stored.scheduleId,
        workspaceAuthority: stored.workspaceAuthority,
      }}
      jsonOnly={['kind', 'scheduleId', 'workspaceAuthority']}
      label="Input"
    />
  </div>
{/if}

{#if summaryWrap}
  <!-- The same inline-layout payload in a 180px, a 343px and a 600px column. -->
  <div data-testid="summary-wrap-180" class="summary-wrap-180">
    <PayloadInspector value={summaryPayload} label="Result" />
  </div>
  <div data-testid="summary-wrap-343" class="summary-wrap-343">
    <PayloadInspector value={summaryPayload} label="Result" />
  </div>
  <div data-testid="summary-wrap-600" class="summary-wrap-600">
    <PayloadInspector value={summaryPayload} label="Result" />
  </div>
{/if}

{#if new URLSearchParams(globalThis.location.search).has('pointer-targets')}
  <PayloadInspector
    label="Long payload"
    value={'The release notes could not be published because the upstream request did not complete. '.repeat(
      6,
    )}
  />
{/if}

<style>
  /* Column widths as multiples of the 4px spacing token, which the token-literal guard accepts:
     180px, 343px and 600px at the default root size. */
  .summary-wrap-180 {
    inline-size: calc(var(--cinder-space-1) * 45);
  }

  .summary-wrap-343 {
    inline-size: calc(var(--cinder-space-1) * 85.75);
  }

  .summary-wrap-600 {
    inline-size: calc(var(--cinder-space-1) * 150);
  }

  .payload-envelope-layout {
    inline-size: 20rem;
  }
</style>
