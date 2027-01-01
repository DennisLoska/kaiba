import { describe, expect, test } from "bun:test";
import { answerText, noPicks, type Picks, togglePick, withAnswer } from "../../../src/client/agent-chat/questions.ts";
import type { ThreadQuestion } from "../../../src/shared/truth.ts";

type Question = ThreadQuestion["questions"][number];
const one = (more: Partial<Question> = {}): Question => ({
  header: "Storage",
  question: "Which store?",
  multi: false,
  options: [
    { label: "IndexedDB", description: "" },
    { label: "SQLite", description: "" },
    { label: "Files", description: "" },
  ],
  ...more,
});
const ask = (...questions: Question[]): ThreadQuestion => ({ id: "q", asked_at: "2027-01-01T10:00:00.000Z", questions });
const click = (question: ThreadQuestion, ...clicks: [number, string][]): Picks =>
  clicks.reduce<Picks>((picks, [index, label]) => togglePick(question, picks, index, label), noPicks(question));

describe("the options of a question", () => {
  test("another click changes the choice, and the same one takes it back", () => {
    const question = ask(one());
    expect(answerText(question, click(question, [0, "IndexedDB"]))).toBe("IndexedDB");
    expect(answerText(question, click(question, [0, "IndexedDB"], [0, "SQLite"]))).toBe("SQLite");
    expect(answerText(question, click(question, [0, "SQLite"], [0, "SQLite"]))).toBe("");
  });

  test("a question for several answers keeps all, in the order of the options", () => {
    const question = ask(one({ multi: true }));
    expect(answerText(question, click(question, [0, "Files"], [0, "IndexedDB"]))).toBe("IndexedDB, Files");
  });

  test("with several questions, each answer says what it is for", () => {
    const question = ask(one(), one({ header: "", question: "Which test first?" }), one({ header: "Later" }));
    expect(answerText(question, click(question, [1, "Files"], [0, "SQLite"]))).toBe(
      "Storage: SQLite\nWhich test first?: Files",
    );
  });
});

describe("the draft", () => {
  test("a choice fills an empty draft, and the next one takes its place", () => {
    expect(withAnswer("", "", "SQLite")).toBe("SQLite");
    expect(withAnswer("SQLite", "SQLite", "Files")).toBe("Files");
    expect(withAnswer("SQLite", "SQLite", "")).toBe("");
  });

  test("own words stay", () => {
    expect(withAnswer("After the rebase:", "", "SQLite")).toBe("After the rebase:\n\nSQLite");
    expect(withAnswer("After the rebase:\n\nSQLite", "SQLite", "Files")).toBe("After the rebase:\n\nFiles");
    expect(withAnswer("After the rebase:\n\nSQLite", "SQLite", "")).toBe("After the rebase:");
  });

  test("an answer that the user has changed is theirs", () => {
    expect(withAnswer("SQLite, but in a worker", "SQLite", "Files")).toBe("SQLite, but in a worker\n\nFiles");
    expect(withAnswer("SQLite, but in a worker", "SQLite", "")).toBe("SQLite, but in a worker");
  });
});
