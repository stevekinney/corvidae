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

## Commands

```bash
bun run lint
bun run typecheck
bun run test
```
