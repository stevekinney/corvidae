<!--
  Menus for `unhydrated-menus.playwright.ts` (COR-3654): one composed from `Dropdown`'s namespace at
  the start of a row, one from the named parts at its end, so both inline edges are measured. The
  room above and below lets a menu open either way.
-->
<script lang="ts">
  import { Dropdown, DropdownItem, DropdownMenu, DropdownTrigger } from '@lostgradient/cinder';
</script>

<h1 style="margin: 0 0 6rem">Project settings</h1>

<div style="display: flex; justify-content: space-between; gap: 0.5rem">
  <Dropdown id="actions">
    <Dropdown.Trigger>Actions</Dropdown.Trigger>
    <Dropdown.Menu>
      <Dropdown.Item>Edit</Dropdown.Item>
      <Dropdown.Item disabled>Archive</Dropdown.Item>
      <Dropdown.Item href="#documentation">Documentation</Dropdown.Item>
      <Dropdown.Item href="#billing" disabled>Billing</Dropdown.Item>
      <Dropdown.Item variant="danger">Delete</Dropdown.Item>
    </Dropdown.Menu>
  </Dropdown>

  <Dropdown id="share" placement="bottom-end">
    <DropdownTrigger>Share</DropdownTrigger>
    <DropdownMenu>
      <DropdownItem>Copy address</DropdownItem>
      <DropdownItem disabled>Embed</DropdownItem>
      <DropdownItem href="#exports">Exports</DropdownItem>
      <DropdownItem href="#printing" disabled>Print</DropdownItem>
      <DropdownItem>Invite people</DropdownItem>
    </DropdownMenu>
  </Dropdown>
</div>

<div style="block-size: 24rem"></div>
