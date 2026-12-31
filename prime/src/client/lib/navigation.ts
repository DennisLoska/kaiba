import type { ShellLink } from "@pelen/kit/ui";
import { createSignal, mergeProps } from "solid-js";
import { createDynamic } from "solid-js/web";

const [path, setPath] = createSignal(window.location.pathname);
window.addEventListener("popstate", () => setPath(window.location.pathname));

/** The path of the current page. Reactive. */
export const currentPath = path;

export function navigate(to: string): void {
  if (to === path()) return;
  window.history.pushState(null, "", to);
  setPath(to);
  window.scrollTo(0, 0);
}

/** A link inside Prime. It changes the page without a reload, except when a new tab is wanted. */
export const AppLink: ShellLink = (props) =>
  createDynamic(
    () => "a",
    mergeProps(props, {
      onClick(event: MouseEvent) {
        props.onClick?.(event);
        const newTab = event.metaKey || event.ctrlKey || event.shiftKey || event.altKey;
        if (event.defaultPrevented || event.button !== 0 || newTab) return;
        event.preventDefault();
        navigate(props.href);
      },
    }),
  );
