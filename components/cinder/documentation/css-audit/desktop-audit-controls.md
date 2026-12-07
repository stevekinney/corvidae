# Desktop Audit controls

COR-3032 reviewed the Health Audit route at 1280 and 1920 CSS pixels in light and dark. The [archived capture at `ca86e7f6`](https://github.com/stevekinney/corvidae/actions/runs/47722187146) includes the four viewport captures and their computed geometry.

| Observation | Decision |
| --- | --- |
| Resting filter and search outlines | Keep the shared 1px InputFrame and FormField boundary. It measures 3.43:1 in light and 4.20:1 in dark at both widths. The 3:1 floor recorded in Cinder's semantic token source applies in both themes. The geometry review now uses that floor. |
| Seven text sizes | Keep the Cinder roles used in this view. The 24px page title, 16px detail heading and 15px page subtitle anchor different regions. Detail values and product name use 14px, controls and data rows use 13px, column labels use 12px, and keyboard chips and small counters use 11px. The measured sizes serve distinct roles in the shell, table and detail pane. |
| New chat insets | Keep the 32px face and logical 8px leading and 12px trailing padding. The leading plus stays near the neighboring navigation glyphs. The extra trailing inset gives the shortcut its own space. |

The geometry report gives the reviewer the measured values. Check the corresponding screenshot and the component's documented role before changing a shared default.
