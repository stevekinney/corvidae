import type { Snippet } from 'svelte';
export type FormSectionHeadingLevel = 2 | 3 | 4 | 5 | 6;
type FormSectionSharedProps = {
  /** Optional descriptive paragraph rendered under the heading/legend. */
  description?: string;
  /**
   * The description with markup in it, such as a file name in `code`. It takes the place of
   * `description` inside the same paragraph and in the same style, so a page that needs one code
   * span does not draw its own paragraph beside the others.
   */
  descriptionContent?: Snippet;
  /**
   * A short muted note beside the heading, on its baseline ("Read with every chat", "3 of 9").
   * It says what the section is for or how much is in it; a sentence of guidance is the
   * `description`.
   */
  meta?: string;
  /**
   * Places a short count or format note at the title row's end edge. The default keeps a note
   * directly after its heading.
   */
  metaAlign?: 'inline' | 'end';
  /** Column ceiling. Container queries pick the actual rendered count. Default 2. */
  columns?: 1 | 2 | 3 | 4;
  /** Space between ungrouped fields. `loose` uses Cinder's `space-6` step. @default "default" */
  gap?: 'default' | 'loose';
  /**
   * Draws the children as one card on the GroupedList's surface, each child separated from the next
   * by a divider, under a heading sized by its level as a Section title is, and its description.
   * For a page of settings: the children are `SettingRow`s, and a grouped section is always one
   * column.
   */
  grouped?: boolean;
  /**
   * The grouped card's structural edge. `muted` is an opt-in for a dense settings page where the
   * card's surface and row dividers already establish the group.
   */
  borderTone?: 'default' | 'muted';
  /** Additional class merged with `.cinder-form-section`. */
  class?: string;
  /**
   * Children (FormField instances or arbitrary content). Optional: a section with none draws its
   * heading and description alone, for a list that is empty and says so in the page's own words.
   */
  children?: Snippet;
};
/**
 * Discriminated union: `as="fieldset"` requires `heading` (a legend-less fieldset
 * has no accessible group name). `as="section"` (default) treats heading as optional.
 * This makes the inaccessible state unrepresentable in TypeScript.
 */
export type FormSectionProps =
  | (FormSectionSharedProps & {
      /** Wrapper element. Default. */
      as?: 'section';
      /** Heading text rendered as `<h{level}>`. */
      heading?: string;
      /** Heading level. Default 2. */
      headingLevel?: FormSectionHeadingLevel;
    })
  | (FormSectionSharedProps & {
      /** Wrapper element. Use for grouped related inputs. */
      as: 'fieldset';
      /** Required heading — rendered as `<legend>`. */
      heading: string;
      /** Ignored for fieldset (legend is the only heading). */
      headingLevel?: never;
    });
