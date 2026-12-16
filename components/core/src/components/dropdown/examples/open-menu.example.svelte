<script lang="ts" module>
  export const title = 'Open menu';
  export const description =
    'The menu already open, so its parts are visible together: group labels, items, a separator and a danger item. Each part is documented as Dropdown.Menu, Dropdown.Group, Dropdown.Label, Dropdown.Item and Dropdown.Separator.';
</script>

<script lang="ts">
  import { Dropdown } from '@lostgradient/cinder';

  let open = $state(true);
</script>

<!-- The menu opens below its trigger, so the room it needs is reserved under the trigger. -->
<div style="padding-block-end: 16rem;">
  <Dropdown id="dropdown-open-menu" bind:open>
    <Dropdown.Trigger>File actions</Dropdown.Trigger>
    <Dropdown.Menu>
      <Dropdown.Group ariaLabelledby="dropdown-open-menu-document">
        <Dropdown.Label id="dropdown-open-menu-document">Document</Dropdown.Label>
        <Dropdown.Item>Rename</Dropdown.Item>
        <Dropdown.Item>Move</Dropdown.Item>
      </Dropdown.Group>
      <Dropdown.Separator />
      <Dropdown.Item>Copy link</Dropdown.Item>
      <Dropdown.Item variant="danger">Delete</Dropdown.Item>
    </Dropdown.Menu>
  </Dropdown>
</div>
