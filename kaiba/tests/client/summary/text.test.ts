import { describe, expect, test } from "bun:test";
import { defaultFilter, inTheme, splitLinks } from "../../../src/client/summary/text.ts";
import type { SummaryShowcase } from "../../../src/shared/contracts.ts";

describe("splitLinks", () => {
  test("keeps text without an address as it is", () => {
    expect(splitLinks("Animate the icon")).toEqual([{ text: "Animate the icon" }]);
    expect(splitLinks("")).toEqual([{ text: "" }]);
  });

  test("links an address and leaves the punctuation around it", () => {
    const url = "https://github.com/example/app/issues/60";
    expect(splitLinks(url)).toEqual([{ text: url, href: url }]);
    expect(splitLinks(`Drop it (${url}), later.`)).toEqual([
      { text: "Drop it (" },
      { text: url, href: url },
      { text: "), later." },
    ]);
  });

  test("knows the marks around an address from brackets in it", () => {
    const url = "https://example.com/Foo_(bar)";
    expect(splitLinks(`(${url})`)[1]).toEqual({ text: url, href: url });
    for (const mark of ["`", "**", '"']) {
      const parts = splitLinks(`${mark}https://example.com/a${mark}.`);
      expect(parts[1]?.href).toBe("https://example.com/a");
    }
  });

  test("links nothing but https", () => {
    for (const text of ["http://example.com", "javascript:alert(1)", "data:text/html,x"]) {
      expect(splitLinks(text)).toEqual([{ text }]);
    }
  });
});

describe("the showcase", () => {
  const item = (theme: SummaryShowcase["theme"]) => ({ theme }) as SummaryShowcase;

  test("shows an image for any theme in both", () => {
    expect(inTheme(item("any"), "light")).toBe(true);
    expect(inTheme(item("any"), "dark")).toBe(true);
    expect(inTheme(item("dark"), "light")).toBe(false);
    expect(inTheme(item("dark"), "all")).toBe(true);
  });

  test("starts with the theme of the page, if there is an image for it", () => {
    const both = [item("light"), item("dark"), item("any")];
    expect(defaultFilter(both, "dark")).toBe("dark");
    expect(defaultFilter([item("light")], "dark")).toBe("all");
    expect(defaultFilter([item("any")], "light")).toBe("all");
    expect(defaultFilter([], "light")).toBe("all");
  });
});
