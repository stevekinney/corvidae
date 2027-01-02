<script lang="ts" module>
  export const title = 'Right-to-left (RTL)';
  export const description =
    'Logical properties automatically flip collapsed borders and outer corner rounding when the writing direction is RTL.';
</script>

<script lang="ts">
  import {
    Button,
    ButtonGroup,
    Dropdown,
    DropdownItem,
    DropdownMenu,
    DropdownTrigger,
  } from '@lostgradient/cinder';
</script>

<div dir="rtl" lang="ar">
  <ButtonGroup label="خيارات الحفظ">
    <Button>حفظ</Button>
    <Dropdown id="save-options-rtl">
      <DropdownTrigger iconOnly aria-label="المزيد من خيارات الحفظ" />
      <DropdownMenu>
        <DropdownItem>حفظ كمسودة</DropdownItem>
        <DropdownItem>حفظ ونشر</DropdownItem>
      </DropdownMenu>
    </Dropdown>
  </ButtonGroup>
</div>
