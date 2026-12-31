import { cn, IconButton } from "@pelen/kit/ui";
import X from "lucide-solid/icons/x";
import type { ParentProps } from "solid-js";
import { PanelGroup } from "../ui.tsx";

/**
 * On the right, below the buttons of the title bar, or a sheet above them on a phone. It always has its
 * size, also while closed.
 */
export function SidePanel(
  props: ParentProps<{
    id: string;
    title: string;
    count: number;
    closeLabel: string;
    open: boolean;
    onClose: () => void;
    ref: (element: HTMLElement) => void;
  }>,
) {
  return (
    <aside
      ref={(element) => props.ref(element)}
      id={props.id}
      aria-label={props.title}
      data-open={props.open ? "" : undefined}
      inert={!props.open}
      tabindex="-1"
      class="canvas-side slide-panel pelen-scrollbar z-20 overflow-y-auto overscroll-contain rounded-xl border border-border bg-popover text-popover-foreground shadow-lg"
    >
      <PanelGroup
        title={props.title}
        heading="h2"
        count={props.count}
        headerClass={cn(
          "sticky top-0 z-1 mb-0 bg-popover py-1.5 pr-1.5 pl-4",
          "max-md:py-0.5 max-md:pr-0.5",
        )}
        aside={
          <IconButton label={props.closeLabel} variant="ghost" size="sm" onClick={props.onClose}>
            <X class="size-4" />
          </IconButton>
        }
      >
        {props.children}
      </PanelGroup>
    </aside>
  );
}
