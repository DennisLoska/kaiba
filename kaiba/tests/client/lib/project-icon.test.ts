import { describe, expect, test } from "bun:test";
import { projectIconUrl, projectInitials } from "../../../src/client/lib/project-icon-model.ts";

describe("projectInitials", () => {
  test("takes the first letters of two words of the repo name, not of the owner", () => {
    expect(projectInitials("example/my-cool-app")).toBe("MC");
    expect(projectInitials("dennisloska/more_dots")).toBe("MD");
    expect(projectInitials("acme/web.ui")).toBe("WU");
    expect(projectInitials("acme/MissionControl")).toBe("MC");
  });

  test("takes one letter of a single word", () => {
    expect(projectInitials("dennisloska/kaiba")).toBe("K");
    expect(projectInitials("telos")).toBe("T");
  });

  test("reads letters of every script and skips signs", () => {
    expect(projectInitials("acme/.github")).toBe("G");
    expect(projectInitials("acme/über-österreich")).toBe("ÜÖ");
    expect(projectInitials("acme/t3code")).toBe("T");
  });

  test("never is empty", () => {
    expect(projectInitials("")).toBe("?");
    expect(projectInitials("acme/---")).toBe("?");
    expect(projectInitials("acme/kaiba/")).toBe("K");
  });
});

describe("projectIconUrl", () => {
  test("asks the icon route of the epic when no URL is given", () => {
    expect(projectIconUrl("example-app-42")).toBe("/api/epics/example-app-42/icon");
    expect(projectIconUrl("a b/c")).toBe("/api/epics/a%20b%2Fc/icon");
  });

  test("uses a given URL, and none when the repo is known to have no logo", () => {
    expect(projectIconUrl("example-app-42", "/x.svg")).toBe("/x.svg");
    expect(projectIconUrl("example-app-42", null)).toBeNull();
  });
});
