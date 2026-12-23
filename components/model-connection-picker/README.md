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

`@lostgradient/model-connection-picker/workers` presents Workers: identifier, status, where work runs, last seen, capabilities, whether new work may go there, and the actions the host permits. It performs nothing. The host maps its own records to `WorkerPresentation`, owns `selectedWorkerId` and confirms each action.

```svelte
<WorkerList
  label="Workers"
  {workers}
  selectedWorkerId={chosen}
  onSelect={(workerId) => host.choose(workerId)}
  onAction={(workerId, actionId) => host.confirm(workerId, actionId)}
/>
```

Only a connected, eligible Worker can be chosen. A read-only or revoked Worker draws no control.

## Commands

```bash
bun run lint
bun run typecheck
bun run test
```
