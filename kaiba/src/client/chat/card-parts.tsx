import { createSignal, type JSX, onCleanup } from "solid-js";
import { type CardAnswer, type CardApi, type CardView, type Failure, nextLook, nextProblem } from "./actions.ts";

/** What a card of the chat knows about its run or message. It asks the server for it, and again while it changes. */
export function createCardState<T extends CardView>(api: CardApi<T>, proposed: T) {
  // One card is about one thing, so its ID never changes.
  const { id } = proposed;
  const [view, setView] = createSignal<T>(proposed);
  /** Whether the state is that of the server. The one in the conversation can be from long ago. */
  const [isCurrent, setCurrent] = createSignal(false);
  const [isUnknown, setUnknown] = createSignal(false);
  const [isBusy, setBusy] = createSignal(false);
  const [problem, setProblem] = createSignal<Failure>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let latest = 0;
  onCleanup(() => {
    latest = -1;
    clearTimeout(timer);
  });

  /** Only the answer to the latest request counts. */
  const ask = async (request: (id: string) => Promise<CardAnswer<T>>): Promise<CardAnswer<T> | undefined> => {
    clearTimeout(timer);
    if (latest < 0) return undefined;
    const turn = ++latest;
    const answer = await request(id);
    if (turn !== latest) return undefined;
    if (answer.ok) setView(() => answer.action);
    setCurrent(answer.ok);
    setUnknown(!answer.ok && answer.status === 404);
    setProblem((before) => nextProblem(before, answer));
    return answer;
  };
  const look = async () => {
    const answer = await ask(api.read);
    if (!answer) return;
    // Without an answer, it can still go on. Everything else waits for the user.
    const wait = answer.ok || view().state !== "pending" ? nextLook(view(), Date.now()) : undefined;
    if (wait !== undefined && !isUnknown()) timer = setTimeout(look, wait);
  };
  /** Without a click. Only for what the user has allowed to go on by itself. */
  const act = async (verb: "confirm" | "autoConfirm" | "dismiss") => {
    if (isBusy() || !isCurrent()) return;
    setBusy(true);
    setProblem(undefined);
    const answer = await ask(api[verb]);
    setBusy(false);
    // Whatever the answer was, the server knows best how it goes on.
    if (answer) await look();
  };
  void look();

  return {
    view,
    isCurrent,
    isUnknown,
    isBusy,
    problem,
    act,
    /** After a click. A script in the page cannot make a trusted one. */
    decide: async (event: MouseEvent, verb: "confirm" | "dismiss") => {
      if (event.isTrusted) await act(verb);
    },
    lookAgain() {
      setProblem(undefined);
      void look();
    },
  };
}

export const Fact = (props: { name: string; children: string }) => (
  <>
    <dt class="text-muted-foreground">{props.name}</dt>
    <dd class="font-mono text-xs leading-5 [overflow-wrap:anywhere]">{props.children}</dd>
  </>
);

export const Problem = (props: { children: JSX.Element }) => (
  <p role="alert" class="text-destructive [overflow-wrap:anywhere]">
    {props.children}
  </p>
);
