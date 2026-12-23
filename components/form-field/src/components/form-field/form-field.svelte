<script lang="ts" module>
  export type { FormFieldManaged, FormFieldProps } from './form-field.types.ts';
</script>

<script lang="ts">
  import type { FormFieldProps } from './form-field.types.ts';
  import FormFieldFrame from '@lostgradient/foundation/_internal/form-field-frame.svelte';
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import './form-field.css';

  let {
    id,
    label,
    labelVisible = true,
    labelAsCaption,
    description,
    descriptionAction,
    warning,
    warningAction,
    error,
    errorGlyph,
    errorAction,
    note,
    trailing,
    managed,
    required = false,
    optional = false,
    disabled = false,
    class: className,
    children,
  }: FormFieldProps = $props();
</script>

<FormFieldFrame
  {id}
  {label}
  {labelVisible}
  {labelAsCaption}
  {description}
  {descriptionAction}
  {warning}
  {warningAction}
  {error}
  {errorGlyph}
  {errorAction}
  {note}
  {managed}
  {required}
  {optional}
  {disabled}
  class={classNames(className)}
  controlClass={trailing ? 'cinder-form-field__control--row' : undefined}
  after={trailing}
  control={children}
/>
