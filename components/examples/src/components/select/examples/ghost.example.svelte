<script lang="ts" module>
  export const title = 'Ghost variant in a bordered row';
  export const description =
    'variant="ghost" has no border or fill at rest, a neutral tint on hover and while open, the quiet focus ring around the whole control, and keeps its chevron. Inside a bordered container the controls read as one surface, and the row is pulled back so each trigger starts its text on the composer’s text edge, on a wrapped line too (a single trigger that leads its row can use `flush` instead). Each carries a visible prefix, so a bare value never reads as a stray word. At phone width the row wraps, and a control that still does not fit shortens its value with an ellipsis instead of running past the border.';
</script>

<script lang="ts">
  import { Select } from '@lostgradient/cinder';

  const models = [
    { value: 'sonnet', label: 'Claude Sonnet 5.5' },
    { value: 'opus', label: 'Claude Opus 5.5' },
    { value: 'haiku', label: 'Claude Haiku 5.5' },
  ];
  const efforts = [
    { value: 'low', label: 'Low' },
    { value: 'medium', label: 'Medium' },
    { value: 'high', label: 'High' },
  ];
  const permissions = [
    { value: 'asks', label: 'On changes asks' },
    { value: 'all', label: 'Allow all' },
  ];

  let model = $state('sonnet');
  let effort = $state('medium');
  let permission = $state('asks');
</script>

<div
  style="display: flex; flex-direction: column; gap: var(--cinder-space-2); padding: var(--cinder-space-2) calc(var(--cinder-pad-control) + var(--cinder-space-2) + 1px); border: 1px solid var(--cinder-border); border-radius: var(--cinder-radius-lg); inline-size: 34rem; max-inline-size: 100%"
>
  <div style="padding-block: var(--cinder-space-2); color: var(--cinder-text-muted)">
    Message the agent…
  </div>
  <!-- The row is pulled back by a control's inline padding and its 1px border, so every trigger,
       on the first line or on a wrapped one, starts its text on the composer's text edge. -->
  <div
    style="display: flex; flex-wrap: wrap; align-items: center; gap: var(--cinder-space-2) var(--cinder-space-1); margin-inline-start: calc(-1 * (var(--cinder-pad-control) + 1px))"
  >
    <Select
      id="ghost-model"
      label="Model"
      labelVisible={false}
      presentation="listbox"
      variant="ghost"
      size="sm"
      valuePrefix="Model"
      options={models}
      bind:value={model}
    />
    <Select
      id="ghost-effort"
      label="Effort"
      labelVisible={false}
      presentation="listbox"
      variant="ghost"
      size="sm"
      valuePrefix="Effort"
      options={efforts}
      bind:value={effort}
    />
    <Select
      id="ghost-permissions"
      label="Permissions"
      labelVisible={false}
      presentation="listbox"
      variant="ghost"
      size="sm"
      valuePrefix="Permissions"
      options={permissions}
      bind:value={permission}
    />
  </div>
</div>

<div style="margin-block-start: var(--cinder-space-4)">
  <Select
    id="ghost-native"
    label="Native ghost"
    labelVisible={false}
    variant="ghost"
    options={efforts}
    bind:value={effort}
  />
</div>
