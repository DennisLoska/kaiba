import type { CustomPart } from "@pelen/kit/chat";
import { Button, type ChatRendererMap } from "@pelen/kit/ui";
import ArrowUpRight from "lucide-solid/icons/arrow-up-right";
import Ban from "lucide-solid/icons/ban";
import CircleCheck from "lucide-solid/icons/circle-check";
import CircleQuestionMark from "lucide-solid/icons/circle-question-mark";
import CircleX from "lucide-solid/icons/circle-x";
import Clock from "lucide-solid/icons/clock";
import Hand from "lucide-solid/icons/hand";
import LoaderCircle from "lucide-solid/icons/loader-circle";
import { createSignal, createUniqueId, type JSX, onCleanup, Show } from "solid-js";
import { ACTION_PART, type ActionState, type ActionView, OPEN_PART } from "../../shared/ai.ts";
import { Pill, TINTS } from "../inspector/looks.tsx";
import { AppLink } from "../lib/navigation.ts";
import { knownAddress } from "../lib/route.ts";
import { isRecord } from "../lib/util.ts";
import { type ActionAnswer, createActionApi, nextLook, parseAction } from "./actions.ts";

/** The cards of Kaiba in the chat. Everything in them is from a model, so it is only ever shown as text. */
export const createCards = (onOpen: () => void): ChatRendererMap<CustomPart> => ({
  [OPEN_PART]: ({ data }) => <OpenCard data={data} onOpen={onOpen} />,
  [ACTION_PART]: ({ data }) => {
    const action = parseAction(data);
    return action ? <ActionCard proposed={action} /> : <p class="text-sm">Kaiba cannot show this run.</p>;
  },
});

function OpenCard(props: { data: unknown; onOpen: () => void }) {
  const part = () => (isRecord(props.data) ? props.data : {});
  const label = () => (typeof part().label === "string" ? (part().label as string) : "A page of Kaiba");
  return (
    <Show when={knownAddress(part().address)} fallback={<p class="text-sm">{label()}</p>}>
      {(address) => (
        <AppLink
          href={address()}
          onClick={props.onOpen}
          class="press flex min-h-11 items-center gap-2.5 rounded-lg border border-border bg-card px-3 py-2 text-sm hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
        >
          <ArrowUpRight class="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
          <span class="min-w-0 flex-1">
            <span class="block font-medium [overflow-wrap:anywhere]">{label()}</span>
            <span class="block truncate font-mono text-xs text-muted-foreground">{address()}</span>
          </span>
        </AppLink>
      )}
    </Show>
  );
}

const STATES: Record<ActionState, { label: string; icon: typeof Clock; tint: string }> = {
  pending: { label: "Waits for you", icon: Hand, tint: TINTS.warn },
  starting: { label: "Starting", icon: LoaderCircle, tint: TINTS.info },
  running: { label: "Running", icon: LoaderCircle, tint: TINTS.info },
  finished: { label: "Finished", icon: CircleCheck, tint: TINTS.good },
  failed: { label: "Failed", icon: CircleX, tint: TINTS.bad },
  ended: { label: "Ended", icon: CircleQuestionMark, tint: TINTS.quiet },
  dismissed: { label: "Dismissed", icon: Ban, tint: TINTS.quiet },
  expired: { label: "Expired", icon: Clock, tint: TINTS.quiet },
};

const api = createActionApi();

/** A proposed run. Nothing starts before a click in here, and the server runs what it has stored. */
function ActionCard(props: { proposed: ActionView }) {
  const titleId = createUniqueId();
  // One card is about one action, so its ID never changes.
  const { id } = props.proposed;
  const [action, setAction] = createSignal(props.proposed);
  /** Whether the state is that of the server. The one in the conversation can be from long ago. */
  const [isCurrent, setCurrent] = createSignal(false);
  const [isUnknown, setUnknown] = createSignal(false);
  const [isBusy, setBusy] = createSignal(false);
  const [problem, setProblem] = createSignal<string>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let latest = 0;
  onCleanup(() => {
    latest = -1;
    clearTimeout(timer);
  });

  /** Only the answer to the latest request counts. */
  const ask = async (request: (id: string) => Promise<ActionAnswer>): Promise<ActionAnswer | undefined> => {
    clearTimeout(timer);
    const turn = ++latest;
    const answer = await request(id);
    if (turn !== latest) return undefined;
    if (answer.ok) setAction(answer.action);
    setCurrent(answer.ok);
    setUnknown(!answer.ok && answer.status === 404);
    return answer;
  };
  const look = async () => {
    const answer = await ask(api.read);
    if (!answer) return;
    if (!answer.ok && answer.status !== 404) setProblem(answer.error);
    // Without an answer, a run can still be active. Everything else waits for the user.
    const wait = answer.ok || action().state !== "pending" ? nextLook(action(), Date.now()) : undefined;
    if (wait !== undefined && !isUnknown()) timer = setTimeout(look, wait);
  };
  const lookAgain = () => {
    setProblem(undefined);
    void look();
  };
  const decide = async (event: MouseEvent, request: (id: string) => Promise<ActionAnswer>) => {
    // A script in the page cannot make a trusted click.
    if (!event.isTrusted || isBusy() || !isCurrent()) return;
    setBusy(true);
    setProblem(undefined);
    const answer = await ask(request);
    if (answer && !answer.ok) setProblem(answer.error);
    setBusy(false);
    // Whatever the answer was, the server knows best how it goes on.
    if (answer) await look();
  };
  void look();

  const isPending = () => action().state === "pending" && !isUnknown();
  const count = () => action().goal.length;
  return (
    <section
      aria-labelledby={titleId}
      data-action={action().state}
      class="space-y-3 rounded-xl border border-border bg-card p-3 text-sm text-card-foreground shadow-sm"
    >
      <header class="flex flex-wrap items-center justify-between gap-2">
        <h3 id={titleId} class="font-semibold">
          {action().kind === "kaiba" ? "Run a new epic" : "Run a one-shot change"}
        </h3>
        <span role="status">
          <Show when={!isUnknown()}>
            <Pill look={STATES[action().state]} />
          </Show>
        </span>
      </header>
      <dl class="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1">
        <Fact name="Repo">{action().repo}</Fact>
        <Fact name="Folder">{action().folder}</Fact>
        <Fact name="Skill">{`/${action().kind}`}</Fact>
        <Show when={action().sessionId}>{(session) => <Fact name="Session">{session()}</Fact>}</Show>
      </dl>
      <div class="space-y-1">
        <p class="text-xs text-muted-foreground">
          The whole goal, {count().toLocaleString("en-US")} {count() === 1 ? "character" : "characters"}
        </p>
        <p
          data-testid="goal"
          class="rounded-lg bg-muted/60 p-2.5 whitespace-pre-wrap [overflow-wrap:anywhere]"
        >
          {action().goal}
        </p>
      </div>
      <Show when={isPending()}>
        <p class="text-xs text-muted-foreground">
          Claude Code works on this alone, in a new worktree, with the permissions of your own settings. It
          can change files, push and use up your quota.
        </p>
        <div class="flex flex-wrap gap-2">
          <Button loading={isBusy()} disabled={!isCurrent()} onClick={(event) => void decide(event, api.confirm)}>
            Start the run
          </Button>
          <Button
            variant="outline"
            disabled={isBusy() || !isCurrent()}
            onClick={(event) => void decide(event, api.dismiss)}
          >
            Dismiss
          </Button>
        </div>
      </Show>
      <Show when={action().state === "ended"}>
        <p class="text-muted-foreground">It ended while Kaiba was not running, so nobody knows how.</p>
      </Show>
      <Show when={action().state === "expired"}>
        <p class="text-muted-foreground">A proposal waits for 10 minutes. Ask for it again.</p>
      </Show>
      <Show when={action().error}>{(error) => <Problem>{error()}</Problem>}</Show>
      <Show when={isUnknown()}>
        <Problem>Kaiba no longer knows this run. Ask for it again.</Problem>
      </Show>
      <Show when={problem() !== action().error && !isUnknown() && problem()}>
        {(text) => (
          <div class="space-y-2">
            <Problem>{text()}</Problem>
            <Show when={!isCurrent()}>
              <Button variant="outline" size="sm" onClick={lookAgain}>
                Check again
              </Button>
            </Show>
          </div>
        )}
      </Show>
    </section>
  );
}

const Fact = (props: { name: string; children: string }) => (
  <>
    <dt class="text-muted-foreground">{props.name}</dt>
    <dd class="font-mono text-xs leading-5 [overflow-wrap:anywhere]">{props.children}</dd>
  </>
);

const Problem = (props: { children: JSX.Element }) => (
  <p role="alert" class="text-destructive [overflow-wrap:anywhere]">
    {props.children}
  </p>
);
