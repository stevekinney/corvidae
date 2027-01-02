<script lang="ts" module>
  export const title = 'Rows on one rounded surface';
  export const description =
    "The header and footer sit outside the group, on its edge rather than the rows' inset, rows are linked as a whole, and separators start at the text.";
</script>

<script lang="ts">
  import { Badge, GroupedList, GroupedListItem } from '@lostgradient/cinder';
  import Wifi from '@lucide/svelte/icons/wifi';
</script>

<GroupedList header="Wi-Fi" footer="Known networks join automatically.">
  <GroupedListItem href="/settings/home" leadingKind="icon">
    {#snippet leading()}<Wifi size={20} />{/snippet}
    {#snippet title()}<span
        style="display: inline-flex; flex-wrap: wrap; align-items: center; gap: var(--cinder-space-2);"
        ><span>Home</span>&#32;<Badge size="sm" variant="success">Connected</Badge>&#32;<span
          style="color: var(--cinder-text-muted); font-size: var(--cinder-text-sm);">Strong</span
        ></span
      >{/snippet}
  </GroupedListItem>
  <GroupedListItem href="/settings/office" selected>
    {#snippet leading()}<Wifi size={20} />{/snippet}
    {#snippet title()}Office{/snippet}
    {#snippet subtitle()}Known network{/snippet}
  </GroupedListItem>
  <GroupedListItem>
    {#snippet leading()}<Wifi size={20} />{/snippet}
    {#snippet title()}Cafe{/snippet}
  </GroupedListItem>
</GroupedList>
