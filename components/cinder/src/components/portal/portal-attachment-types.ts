export type PortalTargetInput = HTMLElement | string | null | undefined;

export type PortalAttachmentOptions = {
  target?: PortalTargetInput | (() => PortalTargetInput);
  disabled?: boolean | (() => boolean);
  inheritAttributes?: boolean | (() => boolean);
  explicitAttributes?:
    | {
        dir?: string | null | undefined;
        lang?: string | null | undefined;
        dataTheme?: string | null | undefined;
        theme?: string | null | undefined;
      }
    | (() => {
        dir?: string | null | undefined;
        lang?: string | null | undefined;
        dataTheme?: string | null | undefined;
        theme?: string | null | undefined;
      });
  source?: HTMLElement | null | undefined | (() => HTMLElement | null | undefined);
  /**
   * Whether an inherited direction falls back to the source's computed `direction` when no
   * ancestor has a `dir` attribute (default `true`), and watches it for changes. Reading computed
   * style forces a style recalculation, so a wrapper that only holds hidden content, mounted once
   * per row of a table, passes `false` to inherit `dir` attributes alone (COR-2906).
   */
  computedDirection?: boolean;
};
