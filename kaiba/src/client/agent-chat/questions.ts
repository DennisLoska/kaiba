import type { ThreadQuestion } from "../../shared/truth.ts";
import { insertSteering } from "../inspector/composer-state.ts";

/** The chosen labels of each question, in the order of the questions. */
export type Picks = readonly (readonly string[])[];

export const noPicks = ({ questions }: ThreadQuestion): Picks => questions.map(() => []);

/** A second click takes a choice back. Only a question for several answers keeps more than one. */
export function togglePick({ questions }: ThreadQuestion, picks: Picks, index: number, label: string): Picks {
  const { multi = false, options = [] } = questions[index] ?? {};
  return questions.map((_, at) => {
    const before = picks[at] ?? [];
    if (at !== index) return before;
    if (before.includes(label)) return before.filter((each) => each !== label);
    if (!multi) return [label];
    // In the order of the options, so the text does not depend on the order of the clicks.
    return options.map((option) => option.label).filter((each) => each === label || before.includes(each));
  });
}

/** What the agent gets: the choice alone, or one line for each of several questions. */
export function answerText({ questions }: ThreadQuestion, picks: Picks): string {
  const only = questions.length === 1;
  return questions
    .flatMap(({ header, question }, index) => {
      const labels = (picks[index] ?? []).join(", ");
      if (labels === "") return [];
      return only ? [labels] : [`${header || question}: ${labels}`];
    })
    .join("\n");
}

/** The draft with `next` in place of `before`, which an earlier click wrote. Own words stay. */
export function withAnswer(draft: string, before: string, next: string): string {
  if (before !== "" && (draft === before || draft.endsWith(`\n\n${before}`))) {
    const own = draft.slice(0, draft.length - before.length);
    return next === "" ? own.trimEnd() : own + next;
  }
  return next === "" ? draft : insertSteering(draft, next);
}
