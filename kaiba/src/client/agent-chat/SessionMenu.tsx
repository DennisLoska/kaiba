import { DropdownMenu as Menu } from "@kobalte/core/dropdown-menu";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@pelen/kit/ui";
import Check from "lucide-solid/icons/check";
import Ellipsis from "lucide-solid/icons/ellipsis";
import ExternalLinkIcon from "lucide-solid/icons/external-link";
import Info from "lucide-solid/icons/info";
import Maximize2 from "lucide-solid/icons/maximize-2";
import Workflow from "lucide-solid/icons/workflow";
import { createMemo, createSignal, For, Show } from "solid-js";
import type { AgentSession } from "../../shared/sessions.ts";
import { timeAgo } from "../dashboard/time.ts";
import {
  ACTIVITY_LABELS,
  type Activity,
  activityOf,
  MATCH_LABELS,
} from "../inspector/session-model.ts";
import { createReconciledList } from "../lib/live.tsx";
import { safeHref } from "../lib/links.ts";
import { navigate } from "../lib/navigation.ts";
import { RoleBadge } from "../chat/RoleBadge.tsx";
import { sessionLabel } from "./session-label.ts";

const ICON = "size-4 text-muted-foreground";

/** Everything about the chat that is not the chat: the other sessions, and ways to elsewhere. */
export function SessionMenu(props: {
  sessions: readonly AgentSession[];
  chosen: AgentSession | undefined;
  /** What the chosen one does, which is newer than in the list. */
  activity: Activity;
  roleOf: (session: AgentSession) => string | undefined;
  /** What the session of the `thread` is, such as the agent of this node. */
  agentLabel: string;
  /** Also called for the session that is already chosen, because that choice is a consent. */
  onPick: (session: AgentSession) => void;
  threadUrl: string | undefined;
  /** The same chat or node on another page of Kaiba. */
  elsewhere: { label: string; address: string; isChat: boolean };
  /** Without it there are no details. */
  onDetails?: () => void;
}) {
  const [isOpen, setOpen] = createSignal(false);
  let opensDetails = false;
  /**
   * With the chosen session, also after it left the list. An open menu keeps the ones that it shows, so
   * the user can also pick one that has left since.
   */
  const all = createMemo<readonly AgentSession[]>((before) => {
    if (isOpen() && before.length > 0) return before;
    const { chosen, sessions } = props;
    return !chosen || sessions.some(({ id }) => id === chosen.id) ? sessions : [chosen, ...sessions];
  }, []);
  const rows = createReconciledList(() => all().map((session) => ({ ...session })), "id");
  const describe = (session: AgentSession) =>
    [
      session.matchType === "thread" ? props.agentLabel : MATCH_LABELS[session.matchType],
      ACTIVITY_LABELS[session.id === props.chosen?.id ? props.activity : activityOf(session.held, false)],
      timeAgo(session.updatedAt, Date.now()),
    ]
      .join(" · ");

  return (
    <DropdownMenu open={isOpen()} onOpenChange={setOpen} placement="bottom-end" gutter={6}>
      <DropdownMenuTrigger
        type="button"
        aria-label="More about this chat"
        title="Sessions, thread and details"
        class="press inline-flex size-9 shrink-0 items-center justify-center rounded-lg text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring aria-expanded:bg-accent max-md:size-11"
      >
        <Ellipsis class="size-4.5" aria-hidden="true" />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        class="pelen-scrollbar max-h-[min(26rem,var(--kb-popper-content-available-height))] w-[min(21rem,calc(100vw-1.5rem))] overflow-y-auto rounded-xl p-1.5"
        onCloseAutoFocus={(event) => {
          if (!opensDetails) return;
          opensDetails = false;
          event.preventDefault();
          // After the menu has given the focus to its button, where the dialog then returns it.
          queueMicrotask(() => props.onDetails?.());
        }}
      >
        <Show when={rows().length > 0}>
          <Menu.RadioGroup value={props.chosen?.id}>
            <Menu.GroupLabel class="px-2.5 pt-1 pb-1.5 text-xs font-medium text-muted-foreground">
              {rows().length === 1 ? "Session" : "Sessions"}
            </Menu.GroupLabel>
            <For each={rows()}>
              {(session) => (
                <Menu.RadioItem
                  value={session.id}
                  closeOnSelect
                  onSelect={() => props.onPick({ ...session })}
                  class="flex cursor-pointer items-start gap-2 rounded-lg px-2.5 py-2 text-sm outline-none select-none data-[highlighted]:bg-accent"
                >
                  <span class="min-w-0 flex-1">
                    <span class="flex min-w-0 items-center gap-1.5">
                      <Show when={props.roleOf(session)}>{(role) => <RoleBadge role={role()} class="shrink-0" />}</Show>
                      <span class="truncate font-medium">{sessionLabel(session)}</span>
                    </span>
                    <span class="block text-xs text-muted-foreground">{describe(session)}</span>
                  </span>
                  <Menu.ItemIndicator>
                    <Check class="mt-0.5 size-4 text-primary" aria-hidden="true" />
                  </Menu.ItemIndicator>
                </Menu.RadioItem>
              )}
            </For>
          </Menu.RadioGroup>
          <DropdownMenuSeparator class="my-1.5 border-border" />
        </Show>
        <Show when={props.onDetails}>
          <DropdownMenuItem
            class="rounded-lg px-2.5 py-2"
            icon={<Info class={ICON} aria-hidden="true" />}
            onSelect={() => (opensDetails = true)}
          >
            Details
          </DropdownMenuItem>
        </Show>
        {/* A browser cannot open the address of a thread that only its app knows. */}
        <Show when={/^https:/i.test(props.threadUrl ?? "") && safeHref(props.threadUrl)}>
          {(href) => (
            <Menu.Item
              as="a"
              href={href()}
              target="_blank"
              rel="noopener noreferrer"
              class="flex cursor-pointer items-center gap-2 rounded-lg px-2.5 py-2 text-sm outline-none select-none data-[highlighted]:bg-accent"
            >
              <ExternalLinkIcon class={ICON} aria-hidden="true" />
              Open thread
            </Menu.Item>
          )}
        </Show>
        <DropdownMenuItem
          class="rounded-lg px-2.5 py-2"
          icon={
            <Show
              when={props.elsewhere.isChat}
              fallback={<Workflow class={ICON} aria-hidden="true" />}
            >
              <Maximize2 class={ICON} aria-hidden="true" />
            </Show>
          }
          onSelect={() => navigate(props.elsewhere.address)}
        >
          {props.elsewhere.label}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
