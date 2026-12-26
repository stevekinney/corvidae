<script lang="ts" module>
  export type { CopyButtonProps } from './copy-button.types.ts';
</script>

<script lang="ts">
  import type { CopyButtonProps } from './copy-button.types.ts';

  import Check from '@lucide/svelte/icons/check';
  import Copy from '@lucide/svelte/icons/copy';
  import { getTooltipTriggerContext } from '@lostgradient/foundation/_internal/tooltip-trigger-context.ts';
  import { copyToClipboard } from '@lostgradient/foundation/utilities/clipboard.ts';
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import { devWarn } from '@lostgradient/foundation/utilities/dev-warn.ts';
  import { useFinePointer } from '@lostgradient/foundation/utilities/use-fine-pointer.svelte.ts';
  import Tooltip from '@lostgradient/tooltip/components/tooltip/tooltip.svelte';
  import VisuallyHiddenLiveRegion from '@lostgradient/foundation/components/_visually-hidden-live-region.svelte';
  import { COPIED_MESSAGE, COPY_FAILED_MESSAGE } from './copy-messages.ts';
  import './copy-button.css';

  let {
    value,
    html,
    image,
    confirmDuration = 1500,
    label,
    copiedLabel,
    textVisible = false,
    appearance = 'default',
    class: className,
    children,
    confirmation,
    onError,
    onCopiedChange,
    // `...rest` carries every other native button attribute (id, data-*, form, name,
    // tabindex, etc.) through to the rendered element. The component's controlled attrs
    // (aria-label, aria-live, onclick, data-cinder-copied) are Omit-ted from the prop
    // type AND rendered explicitly AFTER {...rest} below, so they always win — even if a
    // consumer bypasses the types to inject one, the later attribute on the element
    // overrides the spread value.
    ...rest
  }: CopyButtonProps = $props();

  let copied = $state(false);
  let resetTimer: ReturnType<typeof setTimeout> | undefined;
  // A failed write is announced for as long as a success would be. It changes nothing visible.
  let failed = $state(false);
  let failureTimer: ReturnType<typeof setTimeout> | undefined;
  // Counts failures, so a second one in a row is announced again.
  let failures = $state(0);

  // A finger never leaves the button the way a mouse does, so after a tap the tooltip stayed open
  // over whatever was above it. Once it has said "Copied" there, it has nothing left to say.
  const finePointer = useFinePointer();
  let copiedOnce = $state(false);

  // Drive the announcement from a dedicated live region (below), not from
  // aria-live on the button itself. A live region on an interactive control
  // double-announces (the AT reads the button's name on focus AND as a live
  // change) and conflicts with the button role — it's an ARIA anti-pattern.
  const announcement = $derived(
    failed ? COPY_FAILED_MESSAGE : copied ? (copiedLabel ?? COPIED_MESSAGE) : '',
  );
  const accessibleName = $derived(label ?? 'Copy to clipboard');
  const tooltipText = $derived.by(() => {
    if (copied) return 'Copied';
    return copiedOnce && !finePointer.current ? '' : accessibleName;
  });
  // The Copy icon is the face; words follow it only when asked for, or when the page writes its own.
  const textFace = $derived(textVisible || children !== undefined);
  // Inside a page's own Tooltip the icon face leaves the tooltip to it, so there is only one.
  const insideTooltip = getTooltipTriggerContext() !== undefined;

  async function handleClick() {
    const richClipboardContent: { html?: string; image?: Blob | string } = {};
    if (html !== undefined) richClipboardContent.html = html;
    if (image !== undefined) richClipboardContent.image = image;
    const ok = await copyToClipboard(value, richClipboardContent);
    if (failureTimer) clearTimeout(failureTimer);
    if (!ok) {
      failed = true;
      failures += 1;
      failureTimer = setTimeout(() => {
        failed = false;
      }, confirmDuration);
      // A page that handles the failure needs no warning about it.
      if (onError === undefined) devWarn('[cinder/CopyButton] Clipboard write failed.');
      else onError();
      return;
    }
    failed = false;
    copied = true;
    copiedOnce = true;
    onCopiedChange?.(true);
    if (resetTimer) clearTimeout(resetTimer);
    resetTimer = setTimeout(() => {
      copied = false;
      onCopiedChange?.(false);
    }, confirmDuration);
  }

  $effect(() => {
    return () => {
      if (resetTimer) clearTimeout(resetTimer);
      if (failureTimer) clearTimeout(failureTimer);
    };
  });
</script>

<!-- The button keeps a STABLE accessible name (it remains a "copy" control even
     while showing the confirmation). Success feedback is announced by the
     separate live region below, not via aria-live on the button — putting a live
     region on the interactive control double-announces and conflicts with the
     button role. -->
{#snippet face()}
  <button
    {...rest}
    type="button"
    data-cinder-copied={copied || undefined}
    data-cinder-appearance={appearance === 'inline' ? appearance : undefined}
    aria-label={accessibleName}
    data-cinder-icon-only={textFace ? undefined : ''}
    onclick={handleClick}
    class={classNames('cinder-copy-button', className)}
  >
    <!-- Accessible name comes from `aria-label`. The icon is always present and decorative: Copy
         at rest, Check once copied. Visible words are presentational only; the announcement is
         owned by the live region. -->
    {#if copied}
      <Check class="cinder-copy-button__icon" aria-hidden="true" />
    {:else}
      <Copy class="cinder-copy-button__icon" aria-hidden="true" />
    {/if}
    {#if textFace}
      <!-- Both words are laid out in one cell and only the current one shows, so the button is
           as wide copied as at rest and nothing beside it moves. -->
      <span class="cinder-copy-button__words">
        <span class="cinder-copy-button__word" data-cinder-current={copied ? undefined : ''}>
          {#if children}{@render children()}{:else}Copy{/if}
        </span>
        <span class="cinder-copy-button__word" data-cinder-current={copied ? '' : undefined}>
          {#if confirmation}{@render confirmation()}{:else}Copied{/if}
        </span>
      </span>
    {/if}
  </button>
{/snippet}

{#if textFace || insideTooltip}
  {@render face()}
{:else}
  <!-- The icon-only face shows its name in a tooltip; the button is already named by it. Once
       copied the tooltip says so with the Check, rather than still offering to copy, so the press
       leaves it open. -->
  <Tooltip text={tooltipText} describe={false} closeOnPress={false}>{@render face()}</Tooltip>
{/if}

<!-- Dedicated polite live region: announces the copy confirmation exactly once
     per copy, succeeded or failed, decoupled from the interactive button. -->
<VisuallyHiddenLiveRegion message={announcement} announcementSequence={failures} />
