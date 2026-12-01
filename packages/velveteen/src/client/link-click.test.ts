import { describe, expect, test } from "bun:test";
import { routerTakesClick } from "./link-click.ts";

type LinkClick = Parameters<typeof routerTakesClick>[0];
type LinkAnchor = Parameters<typeof routerTakesClick>[1];

const plain: LinkClick = {
  defaultPrevented: false,
  button: 0,
  metaKey: false,
  ctrlKey: false,
  shiftKey: false,
  altKey: false,
};

function anchor(attributes: Record<string, string> = {}): LinkAnchor {
  return {
    target: attributes["target"] ?? "",
    hasAttribute: (name) => name in attributes,
  };
}

describe("routerTakesClick", () => {
  test("takes a plain primary click on a link", () => {
    expect(routerTakesClick(plain, anchor())).toBe(true);
  });

  test("leaves a click another handler already prevented", () => {
    expect(
      routerTakesClick({ ...plain, defaultPrevented: true }, anchor()),
    ).toBe(false);
  });

  test("leaves a middle or secondary button to the browser", () => {
    expect(routerTakesClick({ ...plain, button: 1 }, anchor())).toBe(false);
    expect(routerTakesClick({ ...plain, button: 2 }, anchor())).toBe(false);
  });

  for (const modifier of [
    "metaKey",
    "ctrlKey",
    "shiftKey",
    "altKey",
  ] as const) {
    test(`leaves a click with ${modifier} to the browser`, () => {
      expect(routerTakesClick({ ...plain, [modifier]: true }, anchor())).toBe(
        false,
      );
    });
  }

  test("leaves a link with a target to the browser", () => {
    expect(routerTakesClick(plain, anchor({ target: "_blank" }))).toBe(false);
  });

  test("leaves a download link to the browser", () => {
    expect(routerTakesClick(plain, anchor({ download: "settings.html" }))).toBe(
      false,
    );
  });

  test("leaves a link marked for a full reload to the browser", () => {
    expect(
      routerTakesClick(plain, anchor({ "data-velveteen-reload": "" })),
    ).toBe(false);
  });
});
