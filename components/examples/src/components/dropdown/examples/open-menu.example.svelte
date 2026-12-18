<script lang="ts" module>
  export const title = 'Every menu part';
  export const description =
    'A menu with each part in it: group labels, items, a separator and a danger item, documented as Dropdown.Menu, Dropdown.Group, Dropdown.Label, Dropdown.Item and Dropdown.Separator. It opens from its button like any menu, so on a phone its sheet never covers the page until it is asked for.';
</script>

<script lang="ts">
  import { Dropdown } from '@lostgradient/cinder';
</script>

<Dropdown id="dropdown-open-menu">
  <Dropdown.Trigger>File actions</Dropdown.Trigger>
  <Dropdown.Menu>
    <Dropdown.Group ariaLabelledby="dropdown-open-menu-document">
      <Dropdown.Label id="dropdown-open-menu-document">Document</Dropdown.Label>
      <Dropdown.Item>Rename</Dropdown.Item>
      <Dropdown.Item>Move</Dropdown.Item>
    </Dropdown.Group>
    <Dropdown.Separator />
    <Dropdown.Item>Copy link</Dropdown.Item>
    <Dropdown.Separator />
    <Dropdown.Item variant="danger">Delete</Dropdown.Item>
  </Dropdown.Menu>
</Dropdown>
