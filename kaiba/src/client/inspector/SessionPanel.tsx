import type { Hazard } from "../../shared/contracts.ts";
import type { NodeThread } from "../../shared/truth.ts";
import { AgentChat } from "../agent-chat/AgentChat.tsx";
import type { Timeline } from "../replay/timeline.ts";
import "./session.css";

/** The chat with the agent of a node, in the tab of the inspector. */
export function SessionPanel(props: {
  epicId: string;
  nodeId: string;
  timeline: Timeline;
  /** The hazards now, also during a replay. */
  hazards: readonly Hazard[];
  thread: NodeThread | null;
  /** Whether the user can see it. */
  isActive: boolean;
  /** Whether the canvas shows an earlier moment. */
  isReplay: boolean;
}) {
  let root!: HTMLDivElement;
  return (
    <div ref={root} class="flex min-h-0 flex-1 flex-col">
      <AgentChat
        epicId={props.epicId}
        nodeId={props.nodeId}
        timeline={props.timeline}
        hazards={props.hazards}
        thread={props.thread}
        variant="panel"
        isActive={props.isActive}
        isReplay={props.isReplay}
        onLeave={() => root.closest<HTMLElement>(".inspector")?.focus({ preventScroll: true })}
      />
    </div>
  );
}
