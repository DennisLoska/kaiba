import { test as base, expect } from "@playwright/test";

/** Chromium says this on a host without a graphics processor, when a page looks for one. */
const NO_GPU = /^console warning: No available adapters\./;

/**
 * The `test` of every spec. It fails when the page logs an error or a warning, throws, or breaks the
 * CSP. A test that causes an error on purpose lists what it expects in `allowedProblems`.
 */
export const test = base.extend<{ allowedProblems: RegExp[]; problems: string[] }>({
  allowedProblems: [[], { option: true }],
  problems: [
    async ({ page, allowedProblems }, use) => {
      const problems: string[] = [];
      page.on("pageerror", (error) => problems.push(`page error: ${error.message}`));
      page.on("console", (message) => {
        if (message.type() !== "error" && message.type() !== "warning") return;
        const text = `console ${message.type()}: ${message.text()} (${message.location().url})`;
        if (!NO_GPU.test(text)) problems.push(text);
      });
      await use(problems);
      // A request can still be on its way through a route when the test is done.
      await page.unrouteAll({ behavior: "ignoreErrors" });
      const unexpected = problems.filter((text) => !allowedProblems.some((ok) => ok.test(text)));
      expect(unexpected).toEqual([]);
    },
    { auto: true },
  ],
});

export { expect };
