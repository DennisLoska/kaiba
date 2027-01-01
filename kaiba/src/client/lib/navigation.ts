import type { ShellLinkProps } from "@pelen/kit/ui";
import { batch, createSignal, mergeProps, untrack } from "solid-js";
import { createDynamic } from "solid-js/web";

/** With one slash at its start. The server accepts more, but a browser reads "//epics" as a host. */
const withOneSlash = (address: string) => address.replace(/^\/+/, "/");
const [path, setPath] = createSignal(withOneSlash(window.location.pathname));
const [search, setSearch] = createSignal(window.location.search);
/** Together, so nothing sees the new path with the old query. */
const show = (pathname: string, query: string) =>
  batch(() => {
    setPath(withOneSlash(pathname));
    setSearch(query);
  });
window.addEventListener("popstate", () => show(window.location.pathname, window.location.search));

/** The path of the current page, without the query. Reactive. */
export const currentPath = path;
/** The query of the current page with its "?", or nothing. Reactive. */
export const currentSearch = search;

/** Goes to an address of Kaiba, which may have a query. With `replace`, back does not return here. */
export function navigate(to: string, { replace = false }: { replace?: boolean } = {}): void {
  const url = new URL(withOneSlash(to), window.location.href);
  const { search: query, hash } = url;
  // Once more, because an address that is only a query keeps the path of the page.
  const pathname = withOneSlash(url.pathname);
  const isSamePath = pathname === untrack(path);
  if (isSamePath && query === untrack(search)) return;
  const address = `${pathname}${query}${hash}`;
  if (replace) window.history.replaceState(null, "", address);
  else window.history.pushState(null, "", address);
  show(pathname, query);
  if (!isSamePath) window.scrollTo(0, 0);
}

/** The query `search` with one parameter set, or removed. A ":" stays readable, as in "issue:43". */
export function withParam(search: string, name: string, value: string | undefined): string {
  const params = new URLSearchParams(search);
  if (value === undefined) params.delete(name);
  else params.set(name, value);
  const query = params.toString().replaceAll("%3A", ":");
  return query && `?${query}`;
}

/** A link inside Kaiba. It changes the page without a reload, except when a new tab is wanted. */
export const AppLink = (props: ShellLinkProps & { title?: string }) =>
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
