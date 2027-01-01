import { Button } from "@pelen/kit/ui";
import Lightbulb from "lucide-solid/icons/lightbulb";
import { createSignal, createUniqueId, Show } from "solid-js";
import type { AgentSession } from "../../shared/sessions.ts";
import type { NodeWait } from "../../shared/waits.ts";
import { writeAccess } from "../chat/write-access.ts";
import { sessionApi } from "../lib/sessions.ts";
import { composerOf, edit, insertSteering } from "./composer-state.ts";
import { BLOCKABLE } from "./session-looks.ts";
import { begin, canNudge, NOT_SENT, nudgeFailure, offerOf, refusalOf, refuse, succeed } from "./wait-state.ts";

/** What became of the suggestion of a node. It lasts longer than one session of its chat shows. */
export function createSuggestion() {
  const [nudge, setNudge] = createSignal(NOT_SENT);
  /** The wait whose message the user has taken over. */
  const [taken, setTaken] = createSignal<string>();
  return { nudge, setNudge, taken, setTaken };
}

/** The message that can get a stuck agent going again, above the field of its chat. It goes out at most once. */
export function WaitSuggestion(props: {
  epicId: string;
  nodeId: string;
  wait: NodeWait | undefined;
  /** The session of the chat. Only one that the server has named can take the message. */
  session: AgentSession;
  state: ReturnType<typeof createSuggestion>;
  onReload: () => void;
  /** The text is in the field now. */
  onEdit: () => void;
}) {
  const textId = createUniqueId();
  const { nudge, setNudge, taken, setTaken } = props.state;
  const [isWhole, setWhole] = createSignal(false);
  const offer = () => {
    const found = offerOf(nudge(), props.wait);
    const isForChat = found?.targets.some(({ sessionId }) => sessionId === props.session.id);
    const isOffered = isForChat && taken() !== props.wait?.id && writeAccess()?.can_write !== false;
    return isOffered ? found : undefined;
  };
  const isPosting = () => nudge().posting !== null;

  const send = async () => {
    const { wait } = props;
    if (!wait || !canNudge(nudge(), wait)) return;
    setNudge((s) => begin(s, wait.id));
    try {
      const request = { waitId: wait.id, sessionId: props.session.id };
      setNudge(succeed(await sessionApi.nudge(props.epicId, props.nodeId, request)));
    } catch (error) {
      setNudge(refuse(wait.id, nudgeFailure(error)));
    }
    // Also after a refusal, which often means that this page is behind.
    props.onReload();
  };

  return (
    <>
      <div role="status" data-testid="wait-refusal">
        <Show when={refusalOf(nudge(), props.wait)}>{(text) => <p class="agent-problem">{text()}</p>}</Show>
      </div>
      <Show when={offer()}>
        {(offer) => (
          <section class="wait-suggestion" aria-label="Suggested message" data-testid="wait-suggestion">
            <div class="flex items-start gap-2">
              <Lightbulb class="mt-0.5 size-4 shrink-0 text-warning" aria-hidden="true" />
              <button
                type="button"
                id={textId}
                aria-expanded={isWhole()}
                title={isWhole() ? undefined : "Show all of it"}
                data-testid="wait-text"
                onClick={() => setWhole((whole) => !whole)}
                class="pelen-scrollbar max-h-36 min-w-0 flex-1 overflow-y-auto rounded-sm text-left text-sm leading-5 [overflow-wrap:anywhere] focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
              >
                <span class={isWhole() ? "block whitespace-pre-wrap" : "line-clamp-2"}>{offer().text}</span>
              </button>
            </div>
            <div class="mt-2 flex items-center justify-end gap-1.5">
              <Button
                variant="ghost"
                size="sm"
                class="press max-md:min-h-11"
                aria-describedby={textId}
                onClick={() => {
                  const { text } = offer();
                  composerOf(props.session.id).update((s) => edit(s, insertSteering(s.draft, text)));
                  setTaken(props.wait?.id);
                  props.onEdit();
                }}
              >
                Edit first
              </Button>
              {/* Not disabled, which would lose the focus. */}
              <Button
                size="sm"
                class={`press max-md:min-h-11 ${BLOCKABLE}`}
                aria-disabled={isPosting()}
                aria-busy={isPosting()}
                aria-describedby={textId}
                onClick={() => void send()}
              >
                {isPosting() ? "Sending" : "Send message"}
              </Button>
            </div>
          </section>
        )}
      </Show>
    </>
  );
}
