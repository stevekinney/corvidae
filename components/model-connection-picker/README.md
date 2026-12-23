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

`@lostgradient/model-connection-picker/workers` presents Workers: name, status and whether new work may go there, where work runs, last seen, capabilities, and the actions the host permits. A Worker's identifier is always in the accessible names, and is shown when its name cannot be trusted to tell it apart: when another listed Worker's name looks the same, or the name is blank or holds an invisible character (including the selectors some emoji carry). Names are compared after compatibility normalization, ignoring case, spacing and invisible characters. Letters from different alphabets that look alike, such as a Cyrillic "а" for a Latin "a", are not detected. The list performs nothing. The host maps its own records to `WorkerPresentation`, owns `selectedWorkerId` and confirms each action.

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

## Commands

```bash
bun run lint
bun run typecheck
bun run test
```
