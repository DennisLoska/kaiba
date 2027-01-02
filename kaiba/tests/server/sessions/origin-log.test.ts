import { expect, test } from "bun:test";
import { parseClaudeLine } from "../../../server/sessions/claude.ts";
import { parseCodexLine } from "../../../server/sessions/codex.ts";
import { ORIGIN_LINES, withOrigin } from "../../../src/shared/origin.ts";
import { claudeUser, codexItem } from "./helpers.ts";

/** As T3 Code writes a message that came through its tools, and the provider keeps it. */
const NOTE = "[T3 Code: this message came through T3 Code's tools, not from the user typing in this chat.]";
const sent = `${NOTE}\n\n${withOrigin("user", "Rebase on main")}`;

test("the log of a joined thread leaves out the line, which follows the note of T3 Code", () => {
  const texts = [
    ...parseClaudeLine(claudeUser(sent), "a"),
    ...parseCodexLine(codexItem({ type: "UserMessage", content: [{ type: "text", text: sent }] }), "b"),
  ].map((entry) => entry?.text);
  expect(texts).toEqual([`${NOTE}\n\nRebase on main`, `${NOTE}\n\nRebase on main`]);
  expect(texts.join()).not.toContain(ORIGIN_LINES.user);
});
