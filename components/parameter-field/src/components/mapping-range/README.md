# MappingRange

Edits the output values at source minimum and maximum using labelled Cinder number fields. Endpoint order is preserved, including descending and flat pairs.

## Usage

```svelte
<script lang="ts">
  import { MappingRange } from '@lostgradient/cinder';
</script>

<MappingRange start={1} end={0} minimum={0} maximum={1} />
```

## Behavior

Supply `onValueChange` to receive both ordered endpoints after a valid field change. The parent owns values and persistence. `children` can supply a source selector. `disabled` disables both endpoint controls. `startLabel` and `endLabel` customize their visible labels. No Apply action is built in.
