<script lang="ts" module>
  import type { IconComponent } from './types.js';

  export type BlockType = 'paragraph' | 'heading1' | 'heading2' | 'heading3' | 'blockquote';

  export type BlockTypeOption = {
    type: BlockType;
    label: string;
    icon: IconComponent;
  };

  export type ToolbarDropdownProps = {
    /** Unique ID for accessibility */
    id: string;
    /** Currently selected block type */
    value: BlockType;
    /** Available block type options */
    options: BlockTypeOption[];
    /** Whether the dropdown is disabled */
    disabled?: boolean;
    /** Callback when selection changes */
    onchange?: (type: BlockType) => void;
    /** Additional CSS classes */
    class?: string;
    /** What the trigger is called, before the current value. Defaults to "Block type". */
    label?: string;
  };
</script>

<script lang="ts">
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import { Dropdown, DropdownTrigger, DropdownMenu, DropdownItem } from '@lostgradient/cinder';

  let {
    id,
    value,
    options,
    disabled = false,
    onchange,
    class: className,
    label = 'Block type',
  }: ToolbarDropdownProps = $props();

  const currentOption = $derived(options.find((opt) => opt.type === value) ?? options[0]);

  function handleSelect(type: BlockType) {
    onchange?.(type);
  }
</script>

<Dropdown {id}>
  <DropdownTrigger
    class={classNames('toolbar-dropdown-trigger', className)}
    {disabled}
    aria-label={`${label}: ${currentOption?.label ?? 'Paragraph'}`}
  >
    {#if currentOption}
      <currentOption.icon class="cinder-icon-sm" />
    {/if}
    <span class="toolbar-dropdown-label">{currentOption?.label ?? 'Paragraph'}</span>
  </DropdownTrigger>
  <DropdownMenu>
    {#each options as option (option.type)}
      {const isActive = $derived(option.type === value)}
      <DropdownItem
        onclick={() => handleSelect(option.type)}
        data-active={isActive ? '' : undefined}
        itemRole="menuitemradio"
        checked={isActive}
      >
        <option.icon class="cinder-icon-sm" />
        <span class="dropdown-item-label">{option.label}</span>
      </DropdownItem>
    {/each}
  </DropdownMenu>
</Dropdown>

<style>
  :global(.toolbar-dropdown-trigger) {
    display: inline-flex;
    align-items: center;
    gap: var(--cinder-space-1);
    height: 1.75rem;
    padding: 0 var(--cinder-space-1-5);
    border: none;
    border-radius: var(--cinder-radius-sm);
    background: transparent;
    color: var(--cinder-text-default);
    font-size: var(--cinder-text-xs);
    font-weight: var(--cinder-font-medium);
    cursor: pointer;
    transition:
      background-color var(--cinder-duration-fast) var(--cinder-ease-standard),
      color var(--cinder-duration-fast) var(--cinder-ease-standard);
  }

  @media (hover: hover) {
    :global(.toolbar-dropdown-trigger:hover:not(:disabled)) {
      background: var(--cinder-surface-hover);
      color: var(--cinder-text-default);
    }
  }

  :global(.toolbar-dropdown-trigger:focus-visible) {
    outline: var(--cinder-ring-width) solid transparent;
    box-shadow: var(--_cinder-focus-ring-shadow);
  }

  @media (forced-colors: active) {
    :global(.toolbar-dropdown-trigger:focus-visible) {
      outline: var(--cinder-ring-width) solid ButtonText;
      outline-offset: 3px;
    }
  }

  :global(.toolbar-dropdown-trigger:disabled) {
    cursor: not-allowed;
    opacity: 0.5;
  }

  .toolbar-dropdown-label {
    min-width: 4rem;
    text-align: left;
  }

  .dropdown-item-label {
    flex: 1;
  }
</style>
