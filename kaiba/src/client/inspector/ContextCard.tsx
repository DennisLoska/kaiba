import CircleDot from "lucide-solid/icons/circle-dot";
import { type Component, Index, type JSX, type ParentProps, Show } from "solid-js";
import { Dynamic } from "solid-js/web";
import { Moment } from "../ui.tsx";
import type { NodeContext, NodeRef, Wait } from "./context.ts";
import { ExternalLink } from "./ExternalLink.tsx";
import { Fact } from "./facts.tsx";
import { type Icon, SEVERITY_LOOKS, STATUS_LOOKS } from "./looks.tsx";
import "./session.css";

/** What the agent does, why, and what it waits for. Always the live state, also during a replay. */
export function ContextCard(props: {
  id: string;
  context: NodeContext;
  /** What happens now, which the session may know better than the epic. */
  now: NodeContext["now"];
  /** Undefined without a session. */
  agent: string | undefined;
  activity: string | undefined;
  /** Whether `agent` is that of the node. Role and model describe no other one. */
  isNodeAgent: boolean;
  /** Without a log below, the card has the room for itself. */
  isAlone?: boolean;
}) {
  // Without a session, the node still knows who works on it.
  const ofAgent = (value: string | undefined) =>
    props.isNodeAgent || props.agent === undefined ? value : undefined;
  const role = () => ofAgent(props.context.role);
  const model = () => ofAgent(props.context.model);
  const agentOrRole = () => props.agent ?? role();
  return (
    <section
      id={props.id}
      aria-label="Details"
      data-testid="context-card"
      class="session-card pelen-scrollbar overflow-y-auto overscroll-contain px-4 pt-2.5 pb-3.5 [overflow-wrap:anywhere]"
      classList={{ "session-card-alone": props.isAlone, "bg-muted/30": !props.isAlone }}
    >
      <dl class="facts">
        <Fact name="Now" value={props.now?.text}>
          {(text) => (
            <>
              {text}
              <Show when={props.now?.ts}>
                {(ts) => (
                  <Moment ts={ts()} clockOnly class="ml-1.5 text-muted-foreground tabular-nums" />
                )}
              </Show>
            </>
          )}
        </Fact>
        <Fact name="Why" value={props.context.why.text}>
          {(text) => (
            <Show when={props.context.why.url} fallback={text}>
              {(url) => (
                <ExternalLink href={url()} wrap>
                  {text}
                </ExternalLink>
              )}
            </Show>
          )}
        </Fact>
        <ListFact name="Waits on" items={props.context.waitsOn}>
          {(wait) => <WaitLine wait={wait()} />}
        </ListFact>
        <Fact name="Agent" value={agentOrRole() ?? model()}>
          {(first) => (
            <>
              {first}
              <Show when={props.agent && role()}>{(text) => <Aside>{text()}</Aside>}</Show>
              <Show when={agentOrRole() && model()}>
                {(text) => <Aside class="font-mono text-[11px]">{text()}</Aside>}
              </Show>
            </>
          )}
        </Fact>
        <Fact name="State" value={props.context.status}>
          {(status) => (
            <>
              <span class={`font-medium ${STATUS_LOOKS[status].text}`}>
                {STATUS_LOOKS[status].label}
              </span>
              <Show when={props.activity}>{(activity) => <Aside>{activity()}</Aside>}</Show>
            </>
          )}
        </Fact>
        <Fact name="Epic" value={props.context.epic.title}>
          {(title) => (
            <>
              <ExternalLink href={props.context.epic.url} wrap>
                {title}
              </ExternalLink>
              <Show when={props.context.wave !== undefined}>
                <Aside>Wave {props.context.wave}</Aside>
              </Show>
            </>
          )}
        </Fact>
        <ListFact name="Follows" items={props.context.follows}>
          {(node) => <NodeLine node={node()} />}
        </ListFact>
        <ListFact name="Depends on" items={props.context.dependsOn}>
          {(node) => <NodeLine node={node()} />}
        </ListFact>
      </dl>
    </section>
  );
}

const Aside = (props: ParentProps<{ class?: string }>) => (
  <span class={`text-muted-foreground ${props.class ?? ""}`}> · {props.children}</span>
);

/** By index, because every event of the epic makes new objects, and a link has to keep the focus. */
function ListFact<T>(props: {
  name: string;
  items: readonly T[];
  children: (item: () => T) => JSX.Element;
}) {
  return (
    <Show when={props.items.length > 0}>
      <dt class="text-muted-foreground">{props.name}</dt>
      <dd class="min-w-0">
        <ul class="space-y-0.5">
          <Index each={props.items}>{(item) => <li>{props.children(item)}</li>}</Index>
        </ul>
      </dd>
    </Show>
  );
}

const Line = (props: ParentProps<{ icon: Icon; tone: string; label?: string }>) => (
  <span class="flex items-start gap-1.5">
    <Dynamic
      component={props.icon as Component<Record<string, unknown>>}
      class={`mt-0.5 size-3.5 shrink-0 ${props.tone}`}
      {...(props.label === undefined ? { "aria-hidden": "true" } : { "aria-label": props.label })}
    />
    <span class="min-w-0">{props.children}</span>
  </span>
);

function NodeLine(props: { node: NodeRef }) {
  const look = () => STATUS_LOOKS[props.node.status];
  return (
    <Line icon={look().icon} tone={look().text} label={look().label}>
      {props.node.label}
    </Line>
  );
}

function WaitLine(props: { wait: Wait }) {
  const of = <K extends Wait["kind"]>(kind: K) =>
    props.wait.kind === kind ? (props.wait as Extract<Wait, { kind: K }>) : undefined;
  return (
    <>
      <Show when={of("node")}>{(wait) => <NodeLine node={wait().node} />}</Show>
      <Show when={of("hazard")}>
        {(wait) => (
          <Line icon={SEVERITY_LOOKS.warn.icon} tone="text-warning" label="Hazard">
            {wait().text}
          </Line>
        )}
      </Show>
      <Show when={of("ci")}>
        {(wait) => (
          <Line icon={CircleDot} tone="text-info">
            <ExternalLink href={wait().url}>CI checks</ExternalLink>
          </Line>
        )}
      </Show>
      <Show when={of("council")}>
        <Line icon={CircleDot} tone="text-info">
          Council verdict
        </Line>
      </Show>
      <Show when={of("pr")}>
        {(wait) => (
          <Line icon={CircleDot} tone="text-info">
            <ExternalLink href={wait().url}>PR #{wait().number}</ExternalLink>
          </Line>
        )}
      </Show>
    </>
  );
}
