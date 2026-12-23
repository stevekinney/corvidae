# @lostgradient/model-connection-picker

Browser-only presentation of model connections: each provider account, its status, the actions the host permits, and the models a person can choose. It loads nothing, stores nothing and holds no credential. The host maps its own data to `ModelConnectionPresentation` and owns `selected`.

```svelte
<ModelConnectionPicker
  label="Model connections"
  {connections}
  {selected}
  onSelect={(selection) => (selected = selection)}
  onAction={(connectionId, actionId) => host.run(connectionId, actionId)}
/>
```

Leave out `onSelect` for a read-only view, and `onAction` to draw no actions. A selected model the catalog no longer lists stays visible and unavailable; the picker never chooses another.

## Workers

`@lostgradient/model-connection-picker/workers` presents Workers: name, status and whether new work may go there, where work runs, last seen, capabilities, and the actions the host permits. Every row shows the Worker's identifier beside its name and carries it in the accessible names, because two names can look the same however they are compared. The list performs nothing. The host maps its own records to `WorkerPresentation`, owns `selectedWorkerId` and confirms each action.

```svelte
<WorkerList
  label="Workers"
  {workers}
  selectedWorkerId={chosen}
  onSelect={(workerId) => host.choose(workerId)}
  onAction={(workerId, actionId) => host.confirm(workerId, actionId)}
/>
```

Only a connected Worker with `eligibility: { kind: 'eligible' }` can be chosen. A read-only or revoked Worker draws no control. A status the list does not recognize is treated as `unknown`. An action with a blank label is not drawn.

Worker identifiers must be unique in the list: rendering throws when two share one. Action identifiers must be unique within their Worker, or a focused button cannot be held to its action.

## Pending actions

The list does not announce that an action is under way. The host says so, with `disabledReason` on the action and its own live region:

```svelte
<script lang="ts">
  import {
    WorkerList,
    type WorkerPresentation,
  } from '@lostgradient/model-connection-picker/workers';

  let { workers }: { workers: readonly WorkerPresentation[] } = $props();
  let pending = $state<string>();
  const shown = $derived(
    workers.map((worker) =>
      worker.id !== pending
        ? worker
        : {
            ...worker,
            actions: worker.actions?.map((action) => ({ ...action, disabledReason: 'Draining' })),
          },
    ),
  );
</script>

<p role="status">{pending === undefined ? '' : `Draining ${pending}`}</p>
<WorkerList label="Workers" workers={shown} onAction={(workerId) => (pending = workerId)} />
```

## Usage

`@lostgradient/model-connection-picker/usage` presents one model call's or one period's usage: the billing source, where the sender says it ran, token counts, what was charged, the provider's quota and a budget. It fetches nothing, converts no event and works out no price or total. The host maps its own records to `UsageRecord`.

```svelte
<UsageBreakdown
  label="Reply usage"
  usage={{
    billing: 'plan',
    runtime: 'local',
    tokens: {
      input: { quality: 'provider-reported', value: '18250' },
      output: { quality: 'unknown' },
    },
    charge: { kind: 'covered-by-plan' },
  }}
/>
```

The words follow the revision 2 semantic event: a value is `provider-reported`, `estimated` or `unknown`, and `runtime` is `local`, `hosted`, `customer-managed` or `unknown`. A reported value stands alone, with one note above the figures when any is reported; an estimate is marked. Other names differ from the event on purpose (`quality`, `value`, `input`, epoch milliseconds): these are display props, and the host’s adapter converts. A charge is never an estimate, and a price worked out from a list is a `modeledRetailValues` entry. `billing: 'none'` takes no charge and only `billing: 'plan'` can be `covered-by-plan`.

Counts are whole decimal strings or `bigint`, and amounts are decimal strings with a three-letter currency; none passes through `Number`, and stated decimal places are kept. A value that is not canonical, such as a sign, an exponent, a leading zero or more than 100 digits before or after the point, reads as unknown.

A bar is drawn only for a stated share, or when what was used or what remains has the same unit and currency as a limit above zero and no stated figure disagrees; where one of two disagreeing figures is an estimate, the reported one draws it. "Limit reached" is said when nothing remains in the limit’s own unit, or when what was used meets the limit and nothing says some remains, and never beside a bar that shows otherwise.

`status` is `loading` or `empty`, which take no figures, or `delayed` or `failed`, which may keep the figures the host still has. With no status and no figures, nothing was recorded. Above kept figures the default words say they are from earlier. Times are in the viewer's zone, and UTC until the page is mounted; pass `timeZone` to fix one. A replaced value is not announced; the host owns any live region.

## Commands

```bash
bun run lint
bun run typecheck
bun run test
```
