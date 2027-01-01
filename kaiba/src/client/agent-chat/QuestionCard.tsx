import { cn } from "@pelen/kit/ui";
import Check from "lucide-solid/icons/check";
import MessageCircleQuestion from "lucide-solid/icons/message-circle-question-mark";
import { createSignal, For, Show } from "solid-js";
import type { ThreadQuestion } from "../../shared/truth.ts";
import { answerText, noPicks, type Picks, togglePick } from "./questions.ts";

/** What was picked, by question. It outlives the card, as the draft with the answer does too. */
const picked = new Map<string, Picks>();

/** What the agent asks, right above the field that its answer goes into. A click sends nothing. */
export function QuestionCard(props: {
  /** Unique over all sessions. */
  id: string;
  question: ThreadQuestion;
  canAnswer: boolean;
  /** Puts `next` into the field, in place of `before`. */
  onAnswer: (before: string, next: string) => void;
}) {
  const [picks, setPicks] = createSignal<Picks>(picked.get(props.id) ?? noPicks(props.question));
  const pick = (index: number, label: string) => {
    const before = answerText(props.question, picks());
    picked.set(props.id, setPicks((all) => togglePick(props.question, all, index, label)));
    props.onAnswer(before, answerText(props.question, picks()));
  };
  return (
    <section class="agent-question pelen-scrollbar" aria-label="Question of the agent">
      <For each={props.question.questions}>
        {(each, index) => (
          <div>
            <p class="flex items-start gap-2 text-sm leading-5">
              <MessageCircleQuestion class="mt-0.5 size-4 shrink-0 text-warning" aria-hidden="true" />
              <span class="min-w-0 [overflow-wrap:anywhere]">
                <span class="font-medium">{each.question || each.header}</span>
                <Show when={each.multi}>
                  <span class="text-muted-foreground"> Several are possible.</span>
                </Show>
              </span>
            </p>
            <Show when={each.options.length > 0}>
              <div class="mt-2 flex flex-wrap gap-1.5 pl-6" role="group" aria-label={each.header || each.question}>
                <For each={each.options}>
                  {(option) => {
                    const isPicked = () => picks()[index()]?.includes(option.label) ?? false;
                    return (
                      <button
                        type="button"
                        class={cn("agent-option press", isPicked() && "is-picked")}
                        title={option.description || undefined}
                        aria-pressed={isPicked()}
                        aria-disabled={!props.canAnswer}
                        onClick={() => props.canAnswer && pick(index(), option.label)}
                      >
                        <Show when={isPicked()}>
                          <Check class="size-3.5 shrink-0" aria-hidden="true" />
                        </Show>
                        {option.label}
                      </button>
                    );
                  }}
                </For>
              </div>
            </Show>
          </div>
        )}
      </For>
    </section>
  );
}
