import { Select, type SelectOption } from "@pelen/kit/ui";
import { createMemo, createSignal, Show } from "solid-js";
import type { AgentSession } from "../../shared/sessions.ts";
import { timeAgo } from "../dashboard/time.ts";
import {
  ACTIVITY_LABELS,
  type Activity,
  activityOf,
  MATCH_LABELS,
  PROVIDER_LABELS,
} from "./session-model.ts";

const nameOf = ({ provider, title }: AgentSession) =>
  title ? `${PROVIDER_LABELS[provider]} · ${title}` : PROVIDER_LABELS[provider];

/** Which agent of the node the panel shows. With a single one there is nothing to choose. */
export function SessionPicker(props: {
  sessions: readonly AgentSession[];
  chosen: AgentSession;
  /** What the chosen one does, which is newer than in the list. */
  activity: Activity;
  /** The role of the node. It describes the agent of the node, and no other one. */
  role: string | undefined;
  /** Also called for the session that is already chosen, because that choice is a consent. */
  onPick: (session: AgentSession) => void;
}) {
  const [isOpen, setIsOpen] = createSignal(false);
  /**
   * With the chosen session, also after it left the list. An open list box keeps the ones that it shows,
   * so the user can also pick one that has left since.
   */
  const all = createMemo<readonly AgentSession[]>((before) => {
    if (isOpen()) return before;
    return props.sessions.some(({ id }) => id === props.chosen.id)
      ? props.sessions
      : [props.chosen, ...props.sessions];
  }, []);
  const toOption = (session: AgentSession): SelectOption => {
    const activity =
      session.id === props.chosen.id ? props.activity : activityOf(session.held, false);
    return {
      value: session.id,
      label: nameOf(session),
      description: [
        MATCH_LABELS[session.matchType],
        session.matchType === "thread" && props.role,
        ACTIVITY_LABELS[activity],
        timeAgo(session.updatedAt, Date.now()),
      ]
        .filter(Boolean)
        .join(" · "),
    };
  };
  const options = createMemo<SelectOption[]>(
    // New options rebuild the list box, which would take the highlighted one from under the user.
    (before) => (isOpen() && before.length > 0 ? before : all().map(toOption)),
    [],
    { equals: areSame },
  );

  return (
    <Show
      when={all().length > 1}
      fallback={
        <p class="flex h-8 min-w-0 items-center text-sm font-medium">
          <span class="truncate" title={nameOf(props.chosen)}>
            {nameOf(props.chosen)}
          </span>
        </p>
      }
    >
      <Select
        aria-label="Session"
        size="sm"
        options={options()}
        value={props.chosen.id}
        onChange={(id) => {
          const picked = all().find((each) => each.id === id);
          if (picked) props.onPick(picked);
        }}
        open={isOpen()}
        onOpenChange={setIsOpen}
        allowDuplicateSelectionEvents
      />
    </Show>
  );
}

const areSame = (a: readonly SelectOption[], b: readonly SelectOption[]) =>
  a.length === b.length &&
  a.every(({ value, label, description }, index) => {
    const other = b[index];
    return value === other?.value && label === other.label && description === other.description;
  });
