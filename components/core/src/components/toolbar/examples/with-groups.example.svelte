<script lang="ts" module>
  export const title = 'Toolbar with groups';
  export const description =
    'Adjacent groups keep related controls together while the toolbar wraps. Each group is one segmented control, so both wear the same selected treatment.';
</script>

<script lang="ts">
  import { Segment, SegmentedControl, Toolbar } from '@lostgradient/cinder';
</script>

<Toolbar aria-label="Preview controls">
  <Toolbar.Group>
    <SegmentedControl
      id="scale"
      label="Scale"
      labelVisible={false}
      value="100"
      onValueChange={() => {}}
    >
      <Segment value="75">75%</Segment>
      <Segment value="100">100%</Segment>
      <Segment value="125">125%</Segment>
    </SegmentedControl>
  </Toolbar.Group>

  <Toolbar.Group>
    <SegmentedControl
      id="layout"
      label="Layout"
      labelVisible={false}
      value="fit"
      onValueChange={() => {}}
    >
      <Segment value="fit">Fit</Segment>
      <Segment value="grid">Grid</Segment>
    </SegmentedControl>
  </Toolbar.Group>
</Toolbar>
